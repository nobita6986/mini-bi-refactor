/**
 * VFIN-01 — Browser-safe Client UI Model, VND BigInt Formatters, Fail-Closed Envelope Parsers,
 * Request Builders, Sanitized Error Classifier, and Two-Phase Evidence Upload Runner.
 *
 * Strict invariants:
 * - Zero runtime Node, server-only, or direct database client imports.
 * - Zero floating-point arithmetic (`Number` / `parseFloat`) on monetary amounts; all money
 *   values stay canonical integer strings at the API boundary and use `BigInt` only for
 *   exact validation, ledger/reconciliation invariant verification, and thousand-grouped display.
 * - Client never computes or sends authority/computed fields (`balance_*`, `document_no`,
 *   `system_balance_minor`, `difference_minor`, `app_user_id`, `storage_key`, etc.).
 */

import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import type { ActorResolution } from "../auth/direct-entry-v2.ts";
import type { DirectEntryPageDecision } from "../auth/direct-entry-page-access.ts";
import {
  vendorFinanceAdminNavPredicate,
  vendorFinanceNavPredicate,
  vendorFinanceRecordNavPredicate,
  type NavActorProjection,
} from "../navigation/registry-capability.ts";
import type {
  ApplySharedAdvanceOffsetBody,
  AssignGlobalRoleBody,
  AssignProjectAccountantBody,
  ClassifiedVendorFinanceContractType,
  ClassifyVendorSubLedgerBody,
  CloseAccountingPeriodBody,
  CreateAccountingPeriodBody,
  CreateVendorReconciliationBody,
  DeleteAccountingPeriodBody,
  EndGlobalRoleBody,
  EndProjectAccountantBody,
  FinanceAccountingPeriod,
  FinanceAccountingPeriodDeleteResponse,
  FinanceAccountingPeriodMutationResponse,
  FinanceAccountingPeriodStatus,
  FinanceListAccountingPeriodsResponse,
  FinancePartnerSafeAccountingPeriod,
  FinanceResolvedPeriodWindow,
  FundSharedAdvanceBody,
  NormalSharedAdvanceMovementType,
  NormalVendorFinanceEntryType,
  PreviewVendorFinanceEntriesBatchBody,
  RecordPaymentWithOffsetBody,
  RecordVendorFinanceEntriesBatchBody,
  RecordVendorFinanceEntryBody,
  RecordVendorRefundBody,
  ReopenAccountingPeriodBody,
  ReserveVendorFinanceEvidenceBody,
  ReverseSharedAdvanceMovementBody,
  ReverseTaxSettlementBody,
  ReverseVendorFinanceEntryBody,
  SettleTaxEntriesBody,
  UpdateAccountingPeriodBody,
  UpdatePartnerTaxTypeBody,
  UpdateVendorFinanceEntryTaxBody,
  VendorFinanceAccountSummary,
  VendorFinanceActiveFilter,
  VendorFinanceActorContextOptionsResponse,
  VendorFinanceAdminGrantState,
  VendorFinanceApplySharedAdvanceOffsetResponse,
  VendorFinanceAssignGlobalRoleResponse,
  VendorFinanceAssignProjectAccountantResponse,
  VendorFinanceBalanceDirection,
  VendorFinanceBalanceFilter,
  VendorFinanceBatchEntryInputItem,
  VendorFinanceBatchPreviewError,
  VendorFinanceBatchPreviewResponse,
  VendorFinanceBatchPreviewRow,
  VendorFinanceBatchRecordResponse,
  VendorFinanceCategoryTotals,
  VendorFinanceClassifySubLedgerResponse,
  VendorFinanceCompanySummary,
  VendorFinanceContextAccountantOption,
  VendorFinanceContextCollaboratorOption,
  VendorFinanceContextPartnerOption,
  VendorFinanceContextProjectOption,
  VendorFinanceContextVendorOption,
  VendorFinanceContractType,
  VendorFinanceContractTypeFilter,
  VendorFinanceDetailSubLedger,
  VendorFinanceDocumentKind,
  VendorFinanceDueStatus,
  VendorFinanceEndGlobalRoleResponse,
  VendorFinanceEndProjectAccountantResponse,
  VendorFinanceEntriesPageResponse,
  VendorFinanceEntryProjection,
  VendorFinanceEntryType,
  VendorFinanceErrorCode,
  VendorFinanceEvidenceDownloadResponse,
  VendorFinanceEvidenceFinalizeResponse,
  VendorFinanceEvidenceMimeType,
  VendorFinanceEvidenceReserveResponse,
  VendorFinanceEvidenceSummary,
  VendorFinanceEvidenceTargetKind,
  VendorFinanceFundSharedAdvanceResponse,
  VendorFinanceGlobalRoleCandidateItem,
  VendorFinanceGlobalRoleCode,
  VendorFinanceGlobalRoleGrantItem,
  VendorFinanceGroupBy,
  VendorFinanceLedgerScope,
  VendorFinanceLedgerScopeFilter,
  VendorFinanceListBalanceDirection,
  VendorFinanceListGlobalRolesAdminResponse,
  VendorFinanceListItem,
  VendorFinanceListPeriodMode,
  VendorFinanceListPeriodWindow,
  VendorFinanceListProjectAccountantsAdminResponse,
  VendorFinanceListSubLedgerItem,
  VendorFinanceMonthlyLegacyRow,
  VendorFinanceMonthlyPartnerSummary,
  VendorFinanceMonthlyPeriodTaxSummary,
  VendorFinanceMonthlyProjectSummary,
  VendorFinanceMonthlyReportAccountantSummary,
  VendorFinanceMonthlyReportResponse,
  VendorFinanceMonthlyReportRow,
  VendorFinanceMonthlySharedAdvanceRow,
  VendorFinanceMonthlyTaxRollupFields,
  VendorFinanceMonthlyTaxStatusFilter,
  VendorFinanceNonProjectSummary,
  VendorFinancePartnerKind,
  VendorFinancePartnerKindFilter,
  VendorFinanceProjectAccountantAssignmentItem,
  VendorFinanceProjectAccountantsAdminProject,
  VendorFinanceProjectGroupItem,
  VendorFinanceProjectSubLedgerItem,
  VendorFinanceReconciliationProjection,
  VendorFinanceReconciliationsPageResponse,
  VendorFinanceRecordPaymentWithOffsetResponse,
  VendorFinanceRecordVendorRefundResponse,
  VendorFinanceReverseSharedAdvanceMovementResponse,
  VendorFinanceReverseTaxSettlementResponse,
  VendorFinanceSettleTaxEntriesResponse,
  VendorFinanceSharedAdvanceMovementProjection,
  VendorFinanceSharedAdvanceMovementsPageResponse,
  VendorFinanceSharedAdvanceMovementType,
  VendorFinanceSingleEntryResponse,
  VendorFinanceSubLedgerClassificationProjection,
  VendorFinanceTaxLedgerItem,
  VendorFinanceTaxLedgerItemsResponse,
  VendorFinanceTaxLedgerStatusFilter,
  VendorFinanceTaxPayeeKind,
  VendorFinanceTaxSettlementProjection,
  VendorFinanceEntryTaxSettlementStatus,
  VendorFinanceTaxType,
  VendorFinanceTaxTypeFilter,
  VendorFinanceUpdatePartnerTaxTypeResponse,
  VendorFinanceVendorDetailResponse,
  VendorFinanceVendorListResponse,
  VendorFinanceVisibilityScope,
  VendorFinanceWriteScope,
} from "./vendor-finance-contract.ts";

// -----------------------------------------------------------------------------
// 1. Canonical Browser-Safe Constants & Display Metadata
// -----------------------------------------------------------------------------
export const VFIN_UI_CONTRACT_VERSION = "vendor-finance/1.0" as const;

export const VFIN_UI_INTERNAL_DISCLAIMER_VI =
  "Chứng từ ghi nhận nội bộ trên hệ thống BI, không phải xác nhận giao dịch ngân hàng hoặc chứng minh tiền đã được chuyển." as const;

export const VFIN_UI_MAX_REASON_LENGTH = 4000;
export const VFIN_UI_MAX_SEARCH_LENGTH = 120;
export const VFIN_UI_MAX_OPENING_BATCH_ITEMS = 200;
export const VFIN_UI_EVIDENCE_MAX_BYTES = 10 * 1024 * 1024; // 10 MiB = 10_485_760

export const VFIN_UI_PG_BIGINT_MAX = BigInt("9223372036854775807");
export const VFIN_UI_PG_BIGINT_MIN = BigInt("-9223372036854775808");
const ZERO_BIGINT = BigInt(0);
const ONE_BIGINT = BigInt(1);

export const VFIN_UI_ENTRY_TYPES = [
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
] as const satisfies readonly VendorFinanceEntryType[];

export const VFIN_UI_NORMAL_ENTRY_TYPES = [
  "DEBT_RECORDED",
  "PAYROLL_RECORDED",
  "PAYMENT_RECORDED",
  "ADVANCE_RECORDED",
  "ADJUSTMENT_INCREASE",
  "ADJUSTMENT_DECREASE",
] as const satisfies readonly NormalVendorFinanceEntryType[];

export const VFIN_UI_CREATOR_NORMAL_ENTRY_TYPES = [
  "DEBT_RECORDED",
  "PAYROLL_RECORDED",
  "PAYMENT_RECORDED",
  "ADJUSTMENT_INCREASE",
  "ADJUSTMENT_DECREASE",
] as const satisfies readonly NormalVendorFinanceEntryType[];

export type DialogRecordVendorFinanceEntryType =
  | NormalVendorFinanceEntryType
  | "ADVANCE_OFFSET_RECORDED";

export const VFIN_UI_DIALOG_RECORD_ENTRY_TYPES = [
  "DEBT_RECORDED",
  "PAYROLL_RECORDED",
  "PAYMENT_RECORDED",
  "ADVANCE_OFFSET_RECORDED",
  "ADJUSTMENT_INCREASE",
  "ADJUSTMENT_DECREASE",
] as const satisfies readonly DialogRecordVendorFinanceEntryType[];

export const VFIN_UI_OPENING_ENTRY_TYPES = [
  "OPENING_PAYABLE",
  "OPENING_ADVANCE",
] as const;

export const VFIN_UI_CREATOR_OPENING_ENTRY_TYPES = [
  "OPENING_PAYABLE",
] as const;

export const VFIN_UI_SHARED_ADVANCE_MOVEMENT_TYPES = [
  "ADVANCE_FUNDED",
  "VENDOR_REFUND_RECORDED",
  "PROJECT_OFFSET_APPLIED",
  "REVERSAL",
] as const satisfies readonly VendorFinanceSharedAdvanceMovementType[];

export const VFIN_UI_NORMAL_SHARED_ADVANCE_MOVEMENT_TYPES = [
  "ADVANCE_FUNDED",
  "VENDOR_REFUND_RECORDED",
  "PROJECT_OFFSET_APPLIED",
] as const satisfies readonly NormalSharedAdvanceMovementType[];

export const VFIN_UI_REDACTED_FIELD_LABEL_VI = "Không hiển thị theo phạm vi quyền" as const;

export const VENDOR_FINANCE_EXPORT_XLSX_MIME =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" as const;

export const SHARED_ADVANCE_MOVEMENT_TYPE_LABELS_VI: Readonly<
  Record<VendorFinanceSharedAdvanceMovementType, string>
> = {
  ADVANCE_FUNDED: "Ứng tiền cho Vendor",
  VENDOR_REFUND_RECORDED: "Vendor hoàn ứng",
  PROJECT_OFFSET_APPLIED: "Khấu trừ vào công nợ dự án",
  REVERSAL: "Hoàn tác bút toán ứng",
};

export const VFIN_UI_DOCUMENT_KINDS = [
  "PAYROLL_VOUCHER",
  "PAYMENT_VOUCHER",
  "ADVANCE_VOUCHER",
  "VENDOR_REFUND_VOUCHER",
  "ADVANCE_OFFSET_VOUCHER",
  "DEBT_ADJUSTMENT_VOUCHER",
  "OPENING_BALANCE_VOUCHER",
] as const satisfies readonly VendorFinanceDocumentKind[];

export const VFIN_UI_EVIDENCE_MIME_TYPES = [
  "image/jpeg",
  "image/png",
] as const satisfies readonly VendorFinanceEvidenceMimeType[];

export const VFIN_UI_EVIDENCE_TARGET_KINDS = [
  "ENTRY",
  "RECONCILIATION",
] as const satisfies readonly VendorFinanceEvidenceTargetKind[];

export const VFIN_UI_ACTIVE_FILTERS = [
  "all",
  "active",
  "inactive",
] as const satisfies readonly VendorFinanceActiveFilter[];

export const VFIN_UI_BALANCE_FILTERS = [
  "all",
  "payable",
  "advance",
  "nonzero",
  "has_entries",
  "uninitialized",
  "overdue",
  "unpaid_tax",
] as const satisfies readonly VendorFinanceBalanceFilter[];

export type VendorFinanceDueStatusFilter = "all" | VendorFinanceDueStatus;

export const VFIN_UI_PARTNER_KINDS = [
  "VENDOR",
  "COLLABORATOR",
] as const satisfies readonly VendorFinancePartnerKind[];

export const VFIN_UI_PARTNER_KIND_FILTERS = [
  "ALL",
  "VENDOR",
  "COLLABORATOR",
] as const satisfies readonly VendorFinancePartnerKindFilter[];

export const PARTNER_KIND_LABELS_VI: Readonly<Record<VendorFinancePartnerKind, string>> = {
  VENDOR: "Vendor",
  COLLABORATOR: "CTV",
};

export const PARTNER_KIND_FILTER_LABELS_VI: Readonly<
  Record<VendorFinancePartnerKindFilter, string>
> = {
  ALL: "Tất cả đối tác",
  VENDOR: "Vendor",
  COLLABORATOR: "CTV",
};

export const VFIN_UI_TAX_TYPES = [
  "VAT",
  "TNCN",
] as const satisfies readonly VendorFinanceTaxType[];

export const VFIN_UI_TAX_TYPE_FILTERS = [
  "all",
  "VAT",
  "TNCN",
  "UNCLASSIFIED",
] as const satisfies readonly VendorFinanceTaxTypeFilter[];

export const TAX_TYPE_FILTER_LABELS_VI: Readonly<Record<VendorFinanceTaxTypeFilter, string>> = {
  all: "Tất cả loại thuế",
  VAT: "VAT (Trả Đối tác)",
  TNCN: "TNCN (Nộp Nhà nước)",
  UNCLASSIFIED: "Chưa phân loại",
};

export const VFIN_UI_MONTHLY_TAX_STATUS_FILTERS = [
  "all",
  "unpaid",
  "settled",
  "has_tax",
] as const satisfies readonly VendorFinanceMonthlyTaxStatusFilter[];

export const MONTHLY_TAX_STATUS_FILTER_LABELS_VI: Readonly<
  Record<VendorFinanceMonthlyTaxStatusFilter, string>
> = {
  all: "Tất cả trạng thái thuế",
  unpaid: "Còn thuế tồn đọng",
  settled: "Đã tất toán hết thuế",
  has_tax: "Có phát sinh thuế",
};

export const VFIN_UI_TAX_LEDGER_STATUS_FILTERS = [
  "UNPAID",
  "PAID",
  "ALL",
] as const satisfies readonly VendorFinanceTaxLedgerStatusFilter[];

export const TAX_LEDGER_STATUS_FILTER_LABELS_VI: Readonly<
  Record<VendorFinanceTaxLedgerStatusFilter, string>
> = {
  UNPAID: "Chưa thanh toán / nộp",
  PAID: "Đã thanh toán / nộp",
  ALL: "Tất cả khoản thuế",
};

export const VFIN_UI_TAX_ELIGIBLE_ENTRY_TYPES: readonly VendorFinanceEntryType[] = [
  "OPENING_PAYABLE",
  "DEBT_RECORDED",
  "PAYROLL_RECORDED",
  "ADJUSTMENT_INCREASE",
  "ADJUSTMENT_DECREASE",
] as const;

export function isTaxEligibleEntryType(entryType: string): boolean {
  return (VFIN_UI_TAX_ELIGIBLE_ENTRY_TYPES as readonly string[]).includes(entryType);
}

export function formatTaxPayeeLabelVi(taxType: VendorFinanceTaxType | null | undefined): string {
  if (taxType === "VAT") return "Trả cho Đối tác";
  if (taxType === "TNCN") return "Nộp Nhà nước";
  return "Chưa phân loại";
}

export function formatTaxRateBpsPercent(bps: number | null | undefined): string {
  if (typeof bps !== "number" || !Number.isSafeInteger(bps) || bps < 0 || bps > 10_000) {
    return "0%";
  }
  const whole = Math.trunc(bps / 100);
  const rem = bps % 100;
  if (rem === 0) return `${whole}%`;
  if (rem % 10 === 0) return `${whole},${rem / 10}%`;
  return `${whole},${String(rem).padStart(2, "0")}%`;
}

export function formatTaxRateBpsInputString(bps: number | null | undefined): string {
  if (typeof bps !== "number" || !Number.isSafeInteger(bps) || bps < 0 || bps > 10_000) {
    return "0";
  }
  const whole = Math.trunc(bps / 100);
  const rem = bps % 100;
  if (rem === 0) return String(whole);
  if (rem % 10 === 0) return `${whole},${rem / 10}`;
  return `${whole},${String(rem).padStart(2, "0")}`;
}

export function parseTaxRatePercentToBps(
  raw: string,
): { ok: true; bps: number } | { ok: false; message: string } {
  const cleaned = raw.trim().replace(/\s+/g, "").replace(/%$/, "").replace(",", ".");
  if (!cleaned) {
    return { ok: true, bps: 0 };
  }
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(cleaned);
  if (!match) {
    return {
      ok: false,
      message: "% thuế phải từ 0% đến 100% (tối đa 2 chữ số thập phân, ví dụ 8 hoặc 10).",
    };
  }
  const whole = Number(match[1]);
  const fracDigits = (match[2] ?? "").padEnd(2, "0");
  const frac = fracDigits ? Number(fracDigits) : 0;
  const bps = whole * 100 + frac;
  if (bps < 0 || bps > 10_000) {
    return {
      ok: false,
      message: "% thuế phải nằm trong khoảng từ 0% đến 100%.",
    };
  }
  return { ok: true, bps };
}

export function computeTaxMinorFromRateBps(amountMinor: string, rateBps: number): string {
  const parsedAmount = parseCanonicalNonNegativeMoneyBigInt(amountMinor);
  if (
    parsedAmount === null ||
    !Number.isSafeInteger(rateBps) ||
    rateBps <= 0 ||
    rateBps > 10_000
  ) {
    return "0";
  }
  const tax = (parsedAmount * BigInt(rateBps) + BigInt(5_000)) / BigInt(10_000);
  return tax.toString();
}

export function computeTotalCostMinor(
  baseMinor: string | null | undefined,
  taxMinor: string | null | undefined,
  includeTax: boolean,
): string {
  const base =
    typeof baseMinor === "string" && UNBOUNDED_SIGNED_DECIMAL_REGEX.test(baseMinor.trim())
      ? BigInt(baseMinor.trim())
      : ZERO_BIGINT;
  if (!includeTax) {
    return base.toString();
  }
  const tax =
    typeof taxMinor === "string" && UNBOUNDED_SIGNED_DECIMAL_REGEX.test(taxMinor.trim())
      ? BigInt(taxMinor.trim())
      : ZERO_BIGINT;
  return (base + tax).toString();
}

export function formatTaxSettlementPresentation(input: {
  tax_type?: VendorFinanceTaxType | null;
  tax_settlement_status?: VendorFinanceEntryTaxSettlementStatus | null;
  tax_paid_date?: string | null;
}): { label: string; tone: UiBadgeTone } {
  switch (input.tax_settlement_status) {
    case "UNPAID":
      return {
        label: input.tax_type === "TNCN" ? "Chưa nộp TNCN" : "Chưa TT VAT",
        tone: "warning",
      };
    case "PAID": {
      const dateSuffix = input.tax_paid_date ? ` (${formatVietnamDateLabel(input.tax_paid_date)})` : "";
      return {
        label:
          input.tax_type === "TNCN"
            ? `Đã nộp NSNN${dateSuffix}`
            : `Đã TT VAT${dateSuffix}`,
        tone: "success",
      };
    }
    case "NONE":
    default:
      return { label: "Không tính thuế", tone: "neutral" };
  }
}

export const VFIN_UI_GROUP_BY_OPTIONS = [
  "partner",
  "project",
] as const satisfies readonly VendorFinanceGroupBy[];

export const GROUP_BY_LABELS_VI: Readonly<Record<VendorFinanceGroupBy, string>> = {
  partner: "Theo Vendor/CTV",
  project: "Theo dự án",
};

export const VFIN_UI_DUE_STATUS_FILTERS = [
  "all",
  "OVERDUE",
  "DUE_TODAY",
  "UPCOMING",
  "PAID",
  "NO_DUE_DATE",
] as const satisfies readonly VendorFinanceDueStatusFilter[];

export const DUE_STATUS_FILTER_LABELS_VI: Readonly<
  Record<VendorFinanceDueStatusFilter, string>
> = {
  all: "Tất cả trạng thái hạn",
  OVERDUE: "Quá hạn",
  DUE_TODAY: "Đến hạn hôm nay",
  UPCOMING: "Chưa đến hạn",
  PAID: "Đã trả hết",
  NO_DUE_DATE: "Chưa đặt hạn",
};

export const VFIN_UI_DEBT_INCREASING_ENTRY_TYPES: readonly NormalVendorFinanceEntryType[] = [
  "DEBT_RECORDED",
  "PAYROLL_RECORDED",
  "ADJUSTMENT_INCREASE",
] as const;

export function isDebtIncreasingEntryType(entryType: string): boolean {
  return (VFIN_UI_DEBT_INCREASING_ENTRY_TYPES as readonly string[]).includes(entryType);
}

export function formatTaxTypeLabelVi(taxType: VendorFinanceTaxType | null | undefined): string {
  if (taxType === "VAT") return "VAT";
  if (taxType === "TNCN") return "TNCN";
  return "Chưa phân loại";
}

export function formatPartnerKindLabelVi(
  partnerKind: VendorFinancePartnerKind | null | undefined,
): string {
  return partnerKind === "COLLABORATOR" ? "CTV" : "Vendor";
}

export function formatDueStatusPresentation(input: {
  due_status?: VendorFinanceDueStatus | null;
  overdue_days?: number | null;
  due_date?: string | null;
}): { label: string; tone: UiBadgeTone } {
  switch (input.due_status) {
    case "OVERDUE": {
      const days =
        typeof input.overdue_days === "number" && input.overdue_days > 0
          ? input.overdue_days
          : 1;
      return { label: `Quá hạn ${days} ngày`, tone: "danger" };
    }
    case "DUE_TODAY":
      return { label: "Đến hạn hôm nay", tone: "warning" };
    case "UPCOMING":
      return { label: "Chưa đến hạn", tone: "info" };
    case "PAID":
      return { label: "Đã trả hết", tone: "success" };
    case "NO_DUE_DATE":
    default:
      return { label: "Chưa đặt hạn", tone: "neutral" };
  }
}

export const ENTRY_TYPE_LABELS_VI: Readonly<Record<VendorFinanceEntryType, string>> = {
  OPENING_PAYABLE: "Số dư đầu kỳ phải trả",
  OPENING_ADVANCE: "Số dư đầu kỳ dư ứng",
  DEBT_RECORDED: "Ghi nhận phát sinh công nợ",
  PAYROLL_RECORDED: "Ghi nhận lương phải trả",
  PAYMENT_RECORDED: "Thanh toán cho Vendor",
  ADVANCE_RECORDED: "Tạm ứng cho Vendor",
  ADVANCE_OFFSET_RECORDED: "Khấu trừ ứng Vendor",
  ADJUSTMENT_INCREASE: "Điều chỉnh tăng phải trả",
  ADJUSTMENT_DECREASE: "Điều chỉnh giảm phải trả",
  REVERSAL: "Hoàn tác bút toán",
};

export const ENTRY_TYPE_DIRECTION_HINTS_VI: Readonly<
  Record<NormalVendorFinanceEntryType, { deltaSign: "+" | "-"; description: string }>
> = {
  DEBT_RECORDED: {
    deltaSign: "+",
    description: "Tăng số dư phải trả cho Vendor (+).",
  },
  PAYROLL_RECORDED: {
    deltaSign: "+",
    description: "Ghi nhận bảng lương phải trả cho Vendor (+).",
  },
  PAYMENT_RECORDED: {
    deltaSign: "-",
    description: "Thanh toán tiền cho Vendor — giảm phải trả (-).",
  },
  ADVANCE_RECORDED: {
    deltaSign: "-",
    description: "Chi tạm ứng cho Vendor — giảm phải trả hoặc tạo dư ứng (-).",
  },
  ADJUSTMENT_INCREASE: {
    deltaSign: "+",
    description: "Điều chỉnh tăng công nợ phải trả cho Vendor (+).",
  },
  ADJUSTMENT_DECREASE: {
    deltaSign: "-",
    description: "Điều chỉnh giảm công nợ phải trả cho Vendor (-).",
  },
};

export const ACTIVE_FILTER_LABELS_VI: Readonly<Record<VendorFinanceActiveFilter, string>> = {
  all: "Tất cả trạng thái",
  active: "Đang hoạt động",
  inactive: "Ngừng hoạt động",
};

export const BALANCE_FILTER_LABELS_VI: Readonly<Record<VendorFinanceBalanceFilter, string>> = {
  all: "Tất cả số dư",
  payable: "Còn phải trả (> 0)",
  advance: "Đang dư ứng (< 0)",
  nonzero: "Còn công nợ / dư ứng (≠ 0)",
  has_entries: "Có bút toán",
  uninitialized: "Chưa có bút toán phát sinh",
  overdue: "Đang có nợ quá hạn",
  unpaid_tax: "Còn thuế chưa nộp/trả",
};

export const VFIN_UI_LEDGER_SCOPE_FILTERS = [
  "all",
  "PROJECT_ACCOUNTANT",
  "LEGACY_UNALLOCATED",
] as const satisfies readonly VendorFinanceLedgerScopeFilter[];

export const LEDGER_SCOPE_FILTER_LABELS_VI: Readonly<
  Record<VendorFinanceLedgerScopeFilter, string>
> = {
  all: "Tất cả phạm vi sổ",
  PROJECT_ACCOUNTANT: "Sổ dự án theo kế toán phụ trách",
  LEGACY_UNALLOCATED: "Sổ lịch sử VFIN-01 (chưa gắn dự án)",
};

export const VFIN_UI_CONTRACT_TYPES = [
  "UNCLASSIFIED",
  "SEASONAL",
  "OFFICIAL",
] as const satisfies readonly VendorFinanceContractType[];

export const VFIN_UI_CLASSIFIED_CONTRACT_TYPES = [
  "SEASONAL",
  "OFFICIAL",
] as const satisfies readonly ClassifiedVendorFinanceContractType[];

export const VFIN_UI_CONTRACT_TYPE_FILTERS = [
  "all",
  "SEASONAL",
  "OFFICIAL",
  "UNCLASSIFIED",
] as const satisfies readonly VendorFinanceContractTypeFilter[];

export const CONTRACT_TYPE_LABELS_VI: Readonly<Record<VendorFinanceContractType, string>> = {
  SEASONAL: "Thời vụ",
  OFFICIAL: "Chính thức",
  UNCLASSIFIED: "Chưa phân loại",
};

export const CONTRACT_TYPE_BADGE_TONES: Readonly<
  Record<VendorFinanceContractType, UiBadgeTone>
> = {
  SEASONAL: "info",
  OFFICIAL: "primary",
  UNCLASSIFIED: "warning",
};

export const CONTRACT_TYPE_FILTER_LABELS_VI: Readonly<
  Record<VendorFinanceContractTypeFilter, string>
> = {
  all: "Tất cả loại hợp đồng",
  SEASONAL: "Hợp đồng Thời vụ",
  OFFICIAL: "Hợp đồng Chính thức",
  UNCLASSIFIED: "Chưa phân loại (sổ hiện hữu)",
};

export const VFIN_UI_REFERENCE_TOTAL_LABEL_VI =
  "Tổng tham khảo (không bù trừ giữa các sổ Thời vụ / Chính thức / Dự án)" as const;

export const VFIN_UI_GLOBAL_ROLE_CODES = [
  "CASH_HOLDER",
  "CASH_HOLDER_RECORD_BEHALF",
  "GLOBAL_RECONCILER",
  "GLOBAL_VIEWER",
] as const satisfies readonly VendorFinanceGlobalRoleCode[];

export const GLOBAL_ROLE_LABELS_VI: Readonly<Record<VendorFinanceGlobalRoleCode, string>> = {
  CASH_HOLDER: "Kế toán cầm tiền (Xem & đối soát toàn cục)",
  CASH_HOLDER_RECORD_BEHALF:
    "Kế toán cầm tiền — Được ghi nhận hộ vào sổ kế toán dự án",
  GLOBAL_RECONCILER: "BoD / Kiểm soát đối soát toàn cục (Không ghi sổ)",
  GLOBAL_VIEWER: "Xem báo cáo toàn cục (Chỉ xem)",
};

export const ADMIN_GRANT_STATE_LABELS_VI: Readonly<
  Record<VendorFinanceAdminGrantState, { label: string; tone: UiBadgeTone }>
> = {
  ACTIVE: { label: "Đang hiệu lực", tone: "success" },
  SCHEDULED: { label: "Chưa kích hoạt", tone: "info" },
  ENDED: { label: "Đã kết thúc", tone: "neutral" },
  CANCELLED: { label: "Đã hủy trước hiệu lực", tone: "warning" },
};

export const PROJECT_REVENUE_MISSING_SOURCE_LABEL_VI =
  "Chưa có nguồn chuẩn" as const;

export const PROJECT_REVENUE_MISSING_SOURCE_NOTE_VI =
  "Hệ thống hiện chưa có bảng doanh thu dự án chuẩn. Cột doanh thu dự án được giữ ở trạng thái Chưa có nguồn chuẩn thay vì suy diễn hoặc ghi 0 ₫ giả." as const;

export type UiBadgeTone = "success" | "warning" | "danger" | "info" | "neutral" | "primary";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const VENDOR_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const PROJECT_ID_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const CALENDAR_MONTH_REGEX = /^([0-9]{4})-(0[1-9]|1[0-2])$/;
const DOCUMENT_NO_REGEX = /^VFIN-[0-9]{4}-[0-9]{6,}$/;
const TAX_SETTLEMENT_DOC_NO_REGEX = /^VTAX-[0-9]{4}-[0-9]{6,}$/;
const POSITIVE_DECIMAL_REGEX = /^[1-9][0-9]{0,18}$/;
const SIGNED_DECIMAL_REGEX = /^-?(?:0|[1-9][0-9]{0,18})$/;
const UNBOUNDED_SIGNED_DECIMAL_REGEX = /^(?:0|-?[1-9][0-9]*)$/;
const GROUPED_THOUSANDS_INTEGER_REGEX = /^-?[1-9][0-9]{0,2}(?:([.,\s])[0-9]{3})+$/;
const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/i;
const CURSOR_TOKEN_REGEX = /^[A-Za-z0-9_-]{4,768}$/;
const FORBIDDEN_TEXT_CONTROL_CHARS = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;
const FORBIDDEN_SINGLE_LINE_CONTROL_CHARS = /[\x00-\x1F\x7F]/;

// -----------------------------------------------------------------------------
// 2. Server Page Gate Pure Decision (`decideVendorFinancePageAccess`)
// -----------------------------------------------------------------------------
export type VendorFinanceServerAccessResult =
  | {
      ok: true;
      can_view: boolean;
      can_record: boolean;
      can_reconcile?: boolean;
      can_manage_project_assignments?: boolean;
    }
  | { ok: false; code: string };

export function decideVendorFinancePageAccess(input: {
  enabledFlag: string | undefined;
  requiredMode: "view" | "record" | "admin";
  actor: ActorResolution | null;
  serverAccess?: VendorFinanceServerAccessResult | null;
}): DirectEntryPageDecision {
  if (input.enabledFlag !== "true") {
    return "NOT_FOUND";
  }
  const actor = input.actor;
  if (!actor) {
    return "TEMPORARY_UNAVAILABLE";
  }
  if (!actor.ok) {
    if (actor.reason === "UNAUTHENTICATED") {
      return "REDIRECT_LOGIN";
    }
    if (actor.reason === "ACTOR_MAPPING_MISSING" || actor.reason === "ACTOR_DISABLED") {
      return "ACCOUNT_UNAVAILABLE";
    }
    return "TEMPORARY_UNAVAILABLE";
  }

  const baseProjection: NavActorProjection = {
    capabilities: actor.actor.capabilities,
    scopes: actor.actor.scopes.map((scope) => ({ kind: scope.kind })),
    ...(actor.actor.effective_grants !== undefined
      ? { effective_grants: actor.actor.effective_grants }
      : {}),
  };

  if (input.requiredMode === "admin") {
    if (vendorFinanceAdminNavPredicate(baseProjection)) {
      return "ALLOW";
    }
    const serverAccess = input.serverAccess;
    if (serverAccess && !serverAccess.ok && serverAccess.code === "ACTOR_NOT_AVAILABLE") {
      return "ACCOUNT_UNAVAILABLE";
    }
    if (serverAccess && serverAccess.ok && serverAccess.can_manage_project_assignments) {
      return "ALLOW";
    }
    return "ACCESS_DENIED";
  }

  if (vendorFinanceRecordNavPredicate(baseProjection)) {
    return "ALLOW";
  }
  if (input.requiredMode === "view" && vendorFinanceNavPredicate(baseProjection)) {
    return "ALLOW";
  }

  const serverAccess = input.serverAccess;
  if (!serverAccess) {
    return "TEMPORARY_UNAVAILABLE";
  }
  if (!serverAccess.ok) {
    if (serverAccess.code === "ACTOR_NOT_AVAILABLE") {
      return "ACCOUNT_UNAVAILABLE";
    }
    if (
      serverAccess.code === "VENDOR_FINANCE_ACCESS_DENIED" ||
      serverAccess.code === "VENDOR_FINANCE_RECORD_DENIED" ||
      serverAccess.code === "VENDOR_FINANCE_RECONCILE_DENIED" ||
      serverAccess.code === "VENDOR_FINANCE_ADMIN_DENIED"
    ) {
      return "ACCESS_DENIED";
    }
    return "TEMPORARY_UNAVAILABLE";
  }

  const enrichedProjection: NavActorProjection = {
    ...baseProjection,
    hasVendorFinanceAccess: serverAccess.can_view,
    hasVendorFinanceRecordAccess: serverAccess.can_view && serverAccess.can_record,
    hasVendorFinanceReconcileAccess:
      serverAccess.can_view && Boolean(serverAccess.can_reconcile),
  };

  const allowed =
    input.requiredMode === "record"
      ? vendorFinanceRecordNavPredicate(enrichedProjection)
      : vendorFinanceNavPredicate(enrichedProjection);
  return allowed ? "ALLOW" : "ACCESS_DENIED";
}

// -----------------------------------------------------------------------------
// 3. BigInt-Only Whole-VND Parsing & Display Formatting (Zero Float Math)
// -----------------------------------------------------------------------------
function groupDigitsThousands(unsignedDigits: string): string {
  return unsignedDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

export function parseCanonicalSignedMoneyBigInt(value: unknown): bigint | null {
  if (typeof value !== "string" || value === "-0" || !SIGNED_DECIMAL_REGEX.test(value)) {
    return null;
  }
  const parsed = BigInt(value);
  if (parsed < VFIN_UI_PG_BIGINT_MIN || parsed > VFIN_UI_PG_BIGINT_MAX) {
    return null;
  }
  return parsed;
}

export function parseCanonicalNonNegativeMoneyBigInt(value: unknown): bigint | null {
  const parsed = parseCanonicalSignedMoneyBigInt(value);
  if (parsed === null || parsed < ZERO_BIGINT) return null;
  return parsed;
}

export function parseCanonicalPositiveMoneyBigInt(value: unknown): bigint | null {
  if (typeof value !== "string" || !POSITIVE_DECIMAL_REGEX.test(value)) {
    return null;
  }
  const parsed = BigInt(value);
  if (parsed < ONE_BIGINT || parsed > VFIN_UI_PG_BIGINT_MAX) {
    return null;
  }
  return parsed;
}

/**
 * Formats a canonical signed integer VND string (`"1500000"`, `"-250000"`, `"0"`)
 * into Vietnamese display format (`"1.500.000 ₫"`, `"-250.000 ₫"`, `"0 ₫"`),
 * preserving exact digits up to `int8` limits without `Number` conversion.
 */
export function formatVndMinor(canonical: string): string {
  const parsed = parseCanonicalSignedMoneyBigInt(canonical);
  if (parsed === null) {
    return "—";
  }
  const normalized = parsed.toString();
  if (normalized.startsWith("-")) {
    return `-${groupDigitsThousands(normalized.slice(1))} ₫`;
  }
  return `${groupDigitsThousands(normalized)} ₫`;
}

/**
 * Formats an aggregated canonical integer VND total (which may exceed single-entry PostgreSQL
 * `bigint` limits when summing multiple valid sub-ledgers) without relaxing single-entry
 * input or API contract `int8` bounds.
 */
export function formatAggregatedVndMinor(canonical: string): string {
  if (typeof canonical !== "string" || !UNBOUNDED_SIGNED_DECIMAL_REGEX.test(canonical)) {
    return "—";
  }
  if (canonical.startsWith("-")) {
    return `-${groupDigitsThousands(canonical.slice(1))} ₫`;
  }
  return `${groupDigitsThousands(canonical)} ₫`;
}

/**
 * Formats a signed ledger delta or difference with explicit `+` for positive amounts.
 */
export function formatSignedVndDelta(canonical: string): string {
  const parsed = parseCanonicalSignedMoneyBigInt(canonical);
  if (parsed === null) {
    return "—";
  }
  if (parsed === ZERO_BIGINT) {
    return "0 ₫";
  }
  if (parsed > ZERO_BIGINT) {
    return `+${groupDigitsThousands(parsed.toString())} ₫`;
  }
  return `-${groupDigitsThousands(parsed.toString().slice(1))} ₫`;
}

/**
 * Formats the absolute value of a canonical money string (`"-250000"` -> `"250.000 ₫"`).
 */
export function formatAbsoluteVndMinor(canonical: string): string {
  const parsed = parseCanonicalSignedMoneyBigInt(canonical);
  if (parsed === null) {
    return "—";
  }
  const absDigits = parsed < ZERO_BIGINT ? parsed.toString().slice(1) : parsed.toString();
  return `${groupDigitsThousands(absDigits)} ₫`;
}

export function formatVendorBalancePresentation(input: {
  current_balance_minor: string;
  balance_direction: VendorFinanceListBalanceDirection;
  entry_count: number;
  has_opening_entry: boolean;
  sub_ledger_count?: number;
}): {
  amountText: string;
  signedText: string;
  statusLabel: string;
  tone: UiBadgeTone;
} {
  if (input.balance_direction === "MULTI_LEDGER") {
    const countLabel =
      typeof input.sub_ledger_count === "number" && input.sub_ledger_count > 1
        ? `${input.sub_ledger_count} sổ dự án riêng`
        : "Nhiều sổ dự án riêng";
    return {
      amountText: countLabel,
      signedText: countLabel,
      statusLabel: "Nhiều sổ dự án (không bù trừ)",
      tone: "primary",
    };
  }
  if (!input.has_opening_entry && input.entry_count === 0) {
    return {
      amountText: "0 ₫",
      signedText: "0 ₫",
      statusLabel: "Chưa khởi tạo đầu kỳ",
      tone: "neutral",
    };
  }
  switch (input.balance_direction) {
    case "PAYABLE":
      return {
        amountText: formatVndMinor(input.current_balance_minor),
        signedText: formatSignedVndDelta(input.current_balance_minor),
        statusLabel: "Phải trả Vendor",
        tone: "warning",
      };
    case "ADVANCE":
      return {
        amountText: formatAbsoluteVndMinor(input.current_balance_minor),
        signedText: formatVndMinor(input.current_balance_minor),
        statusLabel: "Vendor dư ứng",
        tone: "info",
      };
    case "BALANCED":
      return {
        amountText: "0 ₫",
        signedText: "0 ₫",
        statusLabel: "Cân bằng",
        tone: "success",
      };
  }
}

export type NormalizedVndInputResult =
  | { ok: true; canonical: string; value: bigint }
  | { ok: false; code: "VENDOR_FINANCE_AMOUNT_INVALID" | "VENDOR_FINANCE_AMOUNT_OVERFLOW"; message: string };

function extractRawVndIntegerDigits(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.startsWith("+") || trimmed === "-0") {
    return null;
  }
  if (/^-?(?:0|[1-9][0-9]*)$/.test(trimmed)) {
    return trimmed;
  }
  // Accept consistent 3-digit thousand grouping (`1.500.000`, `1,500,000`, `1 500 000`)
  // while rejecting fractional inputs like `100.5` or `100,50` or mixed separators `1.500,000`.
  if (GROUPED_THOUSANDS_INTEGER_REGEX.test(trimmed)) {
    const separators = trimmed.match(/[.,\s]/g) ?? [];
    const uniqueSeparators = new Set(separators);
    if (uniqueSeparators.size === 1) {
      return trimmed.replace(/[.,\s]/g, "");
    }
  }
  return null;
}

export function normalizePositiveVndInput(raw: string): NormalizedVndInputResult {
  const digits = extractRawVndIntegerDigits(raw);
  if (digits === null || digits === "0" || digits.startsWith("-")) {
    return {
      ok: false,
      code: "VENDOR_FINANCE_AMOUNT_INVALID",
      message: "Vui lòng nhập số tiền VND nguyên dương hợp lệ (không có số lẻ thập phân).",
    };
  }
  if (digits.length > 19) {
    return {
      ok: false,
      code: "VENDOR_FINANCE_AMOUNT_OVERFLOW",
      message: "Số tiền vượt giới hạn tối đa cho phép của hệ thống.",
    };
  }
  const value = BigInt(digits);
  if (value < ONE_BIGINT || value > VFIN_UI_PG_BIGINT_MAX) {
    return {
      ok: false,
      code: "VENDOR_FINANCE_AMOUNT_OVERFLOW",
      message: "Số tiền vượt giới hạn tối đa cho phép của hệ thống.",
    };
  }
  return { ok: true, canonical: value.toString(), value };
}

export function normalizeNonNegativeVndInput(raw: string): NormalizedVndInputResult {
  const digits = extractRawVndIntegerDigits(raw);
  if (digits === null || digits.startsWith("-")) {
    return {
      ok: false,
      code: "VENDOR_FINANCE_AMOUNT_INVALID",
      message: "Số tiền đầu kỳ phải là số nguyên VND không âm (nhập 0 nếu bỏ qua Vendor này).",
    };
  }
  if (digits === "0") {
    return { ok: true, canonical: "0", value: ZERO_BIGINT };
  }
  return normalizePositiveVndInput(digits);
}

export function normalizeSignedVndInput(raw: string): NormalizedVndInputResult {
  const digits = extractRawVndIntegerDigits(raw);
  if (digits === null) {
    return {
      ok: false,
      code: "VENDOR_FINANCE_AMOUNT_INVALID",
      message:
        "Số dư xác nhận phải là số nguyên VND hợp lệ (dương nếu còn phải trả, âm nếu Vendor đang dư ứng, hoặc 0).",
    };
  }
  const unsigned = digits.startsWith("-") ? digits.slice(1) : digits;
  if (unsigned.length > 19) {
    return {
      ok: false,
      code: "VENDOR_FINANCE_AMOUNT_OVERFLOW",
      message: "Số dư vượt giới hạn tối đa cho phép của hệ thống.",
    };
  }
  const value = BigInt(digits);
  if (value < VFIN_UI_PG_BIGINT_MIN || value > VFIN_UI_PG_BIGINT_MAX) {
    return {
      ok: false,
      code: "VENDOR_FINANCE_AMOUNT_OVERFLOW",
      message: "Số dư vượt giới hạn tối đa cho phép của hệ thống.",
    };
  }
  return { ok: true, canonical: value.toString(), value };
}

/**
 * Pure client-side preview calculation for the Reconciliation dialog ONLY
 * (`difference = confirmed - system`), using `BigInt` with zero float math.
 * Server remains the sole authority when saving.
 */
export function computeReconciliationDifferencePreview(
  systemBalanceMinor: string,
  confirmedBalanceMinor: string,
): string | null {
  const sys = parseCanonicalSignedMoneyBigInt(systemBalanceMinor);
  const conf = parseCanonicalSignedMoneyBigInt(confirmedBalanceMinor);
  if (sys === null || conf === null) return null;
  const diff = conf - sys;
  if (diff < VFIN_UI_PG_BIGINT_MIN || diff > VFIN_UI_PG_BIGINT_MAX) {
    return null;
  }
  return diff.toString();
}

export function formatVietnamDateLabel(isoDate: string | null | undefined): string {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return "—";
  }
  const [y, m, d] = isoDate.split("-");
  return `${d}/${m}/${y}`;
}

export function formatTimestampVi(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return "—";
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) return isoTimestamp;
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(parsed));
}

export function formatFileSizeVi(sizeBytes: number): string {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) return "—";
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) {
    const kbTenths = Math.round((sizeBytes * 10) / 1024);
    return `${(kbTenths / 10).toFixed(1)} KB`;
  }
  const mbTenths = Math.round((sizeBytes * 10) / (1024 * 1024));
  return `${(mbTenths / 10).toFixed(1)} MB`;
}

// -----------------------------------------------------------------------------
// 4. Route & API URL Builders
// -----------------------------------------------------------------------------
export function isCanonicalUiVendorId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value !== "__system_vendor__" &&
    VENDOR_ID_REGEX.test(value)
  );
}

export function isCanonicalUiProjectId(value: unknown): value is string {
  return typeof value === "string" && PROJECT_ID_REGEX.test(value);
}

export function isUuidString(value: unknown): value is string {
  return typeof value === "string" && UUID_REGEX.test(value);
}

export function buildVendorFinanceContextUrl(): string {
  return "/api/vendor-finance/context";
}

export function buildAccountingPeriodsUrl(params?: {
  status?: FinanceAccountingPeriodStatus;
}): string {
  const sp = new URLSearchParams();
  if (params?.status === "OPEN" || params?.status === "CLOSED") {
    sp.set("status", params.status);
  }
  const qs = sp.toString();
  return qs ? `/api/vendor-finance/periods?${qs}` : "/api/vendor-finance/periods";
}

export function buildCreateAccountingPeriodUrl(): string {
  return "/api/vendor-finance/periods";
}

export function buildCloseAccountingPeriodUrl(periodId: string): string {
  return `/api/vendor-finance/periods/${encodeURIComponent(periodId)}/close`;
}

export function buildReopenAccountingPeriodUrl(periodId: string): string {
  return `/api/vendor-finance/periods/${encodeURIComponent(periodId)}/reopen`;
}

export function buildUpdateAccountingPeriodUrl(periodId: string): string {
  return `/api/vendor-finance/periods/${encodeURIComponent(periodId)}/update`;
}

export function buildDeleteAccountingPeriodUrl(periodId: string): string {
  return `/api/vendor-finance/periods/${encodeURIComponent(periodId)}/delete`;
}

function appendVendorListPeriodParams(
  sp: URLSearchParams,
  params?: {
    period_mode?: VendorFinanceListPeriodMode | null;
    period_id?: string | null;
    month?: string | null;
    from_date?: string | null;
    to_date?: string | null;
  },
): void {
  if (params?.period_mode === "all" || params?.period_mode === "current") {
    sp.set("period_mode", params.period_mode);
  } else if (params?.period_id && isUuidString(params.period_id)) {
    sp.set("period_mode", "period");
    sp.set("period_id", params.period_id.toLowerCase());
  } else if (params?.month && CALENDAR_MONTH_REGEX.test(params.month)) {
    sp.set("period_mode", "month");
    sp.set("month", params.month);
  } else if (
    params?.from_date &&
    params?.to_date &&
    isRealCalendarDate(params.from_date) &&
    isRealCalendarDate(params.to_date)
  ) {
    sp.set("period_mode", "custom");
    sp.set("from_date", params.from_date);
    sp.set("to_date", params.to_date);
  }
}

export type ParsedUrlPeriodSelection =
  | { mode: "all" }
  | { mode: "period"; period_id: string }
  | { mode: "month"; month: string }
  | { mode: "custom"; from_date: string; to_date: string };

export function parsePeriodSelectionFromSearch(
  search: string | URLSearchParams,
): ParsedUrlPeriodSelection | null {
  const sp = typeof search === "string" ? new URLSearchParams(search) : search;
  const rawMode = (sp.get("periodMode") ?? sp.get("period_mode") ?? "").trim().toLowerCase();
  if (rawMode === "all") {
    return { mode: "all" };
  }
  const rawPeriodId = sp.get("periodId") ?? sp.get("period_id") ?? "";
  if (isUuidString(rawPeriodId)) {
    return { mode: "period", period_id: rawPeriodId.toLowerCase() };
  }
  const rawMonth = (sp.get("month") ?? "").trim();
  const monthCheck = validateUiCalendarMonth(rawMonth);
  if (monthCheck.ok) {
    return { mode: "month", month: monthCheck.month };
  }
  const rawFrom = (sp.get("fromDate") ?? sp.get("from_date") ?? "").trim();
  const rawTo = (sp.get("toDate") ?? sp.get("to_date") ?? "").trim();
  const fromCheck = validateUiCalendarDate(rawFrom);
  const toCheck = validateUiCalendarDate(rawTo);
  if (fromCheck.ok && toCheck.ok && fromCheck.date <= toCheck.date) {
    return { mode: "custom", from_date: fromCheck.date, to_date: toCheck.date };
  }
  return null;
}

export function buildVendorListUrl(params?: {
  search?: string | null;
  active?: VendorFinanceActiveFilter;
  balance_filter?: VendorFinanceBalanceFilter;
  project_id?: string | null;
  accountant_ref?: string | null;
  ledger_scope?: VendorFinanceLedgerScopeFilter;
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
  page?: number;
  page_size?: number;
}): string {
  const sp = new URLSearchParams();
  if (params?.search !== undefined && params.search !== null) {
    const trimmed = params.search.trim();
    if (trimmed.length > 0) {
      sp.set("search", trimmed.slice(0, VFIN_UI_MAX_SEARCH_LENGTH));
    }
  }
  if (params?.active && params.active !== "all") {
    sp.set("active", params.active);
  }
  if (params?.balance_filter && params.balance_filter !== "all") {
    sp.set("balance_filter", params.balance_filter);
  }
  if (params?.project_id && isCanonicalUiProjectId(params.project_id)) {
    sp.set("project_id", params.project_id);
  }
  if (params?.accountant_ref && isUuidString(params.accountant_ref)) {
    sp.set("accountant_ref", params.accountant_ref.toLowerCase());
  }
  if (params?.ledger_scope && params.ledger_scope !== "all") {
    sp.set("ledger_scope", params.ledger_scope);
  }
  if (params?.contract_type && params.contract_type !== "all") {
    sp.set("contract_type", params.contract_type);
  }
  if (params?.partner_kind && params.partner_kind !== "ALL") {
    sp.set("partner_kind", params.partner_kind);
  }
  if (params?.tax_type && params.tax_type !== "all") {
    sp.set("tax_type", params.tax_type);
  }
  if (params?.group_by && params.group_by !== "partner") {
    sp.set("group_by", params.group_by);
  }
  if (params?.overdue_only) {
    sp.set("overdue_only", "true");
  }
  appendVendorListPeriodParams(sp, params);
  if (params?.page && Number.isSafeInteger(params.page) && params.page > 1) {
    sp.set("page", String(params.page));
  }
  if (params?.page_size && Number.isSafeInteger(params.page_size)) {
    sp.set("page_size", String(params.page_size));
  }
  const qs = sp.toString();
  return qs ? `/api/vendor-finance/vendors?${qs}` : "/api/vendor-finance/vendors";
}

export function buildVendorDetailUrl(
  vendorId: string,
  params?: {
    partner_kind?: VendorFinancePartnerKind | null;
    project_id?: string | null;
    accountant_ref?: string | null;
    ledger_scope?: VendorFinanceLedgerScope | null;
    contract_type?: VendorFinanceContractType | null;
  },
): string {
  const sp = new URLSearchParams();
  if (params?.partner_kind === "VENDOR" || params?.partner_kind === "COLLABORATOR") {
    sp.set("partner_kind", params.partner_kind);
  }
  if (params?.ledger_scope) {
    sp.set("ledger_scope", params.ledger_scope);
  }
  if (params?.project_id && isCanonicalUiProjectId(params.project_id)) {
    sp.set("project_id", params.project_id);
  }
  if (params?.accountant_ref && isUuidString(params.accountant_ref)) {
    sp.set("accountant_ref", params.accountant_ref.toLowerCase());
  }
  if (params?.contract_type) {
    sp.set("contract_type", params.contract_type);
  }
  const qs = sp.toString();
  const base = `/api/vendor-finance/vendors/${encodeURIComponent(vendorId)}`;
  return qs ? `${base}?${qs}` : base;
}

export function buildVendorEntriesUrl(
  vendorId: string,
  params?: {
    partner_kind?: VendorFinancePartnerKind | null;
    cursor?: string | null;
    entry_type?: VendorFinanceEntryType | null;
    page_size?: number;
    project_id?: string | null;
    accountant_ref?: string | null;
    ledger_scope?: VendorFinanceLedgerScope | null;
    contract_type?: VendorFinanceContractType | null;
    month?: string | null;
    period_id?: string | null;
    from_date?: string | null;
    to_date?: string | null;
    due_status?: VendorFinanceDueStatusFilter | null;
  },
): string {
  const sp = new URLSearchParams();
  if (params?.partner_kind === "VENDOR" || params?.partner_kind === "COLLABORATOR") {
    sp.set("partner_kind", params.partner_kind);
  }
  if (params?.cursor) {
    sp.set("cursor", params.cursor);
  }
  if (params?.entry_type) {
    sp.set("entry_type", params.entry_type);
  }
  if (params?.ledger_scope) {
    sp.set("ledger_scope", params.ledger_scope);
  }
  if (params?.project_id && isCanonicalUiProjectId(params.project_id)) {
    sp.set("project_id", params.project_id);
  }
  if (params?.accountant_ref && isUuidString(params.accountant_ref)) {
    sp.set("accountant_ref", params.accountant_ref.toLowerCase());
  }
  if (params?.contract_type) {
    sp.set("contract_type", params.contract_type);
  }
  if (params?.period_id && isUuidString(params.period_id)) {
    sp.set("period_id", params.period_id.toLowerCase());
  } else if (params?.from_date && params?.to_date) {
    sp.set("from_date", params.from_date);
    sp.set("to_date", params.to_date);
  } else if (params?.month && CALENDAR_MONTH_REGEX.test(params.month)) {
    sp.set("month", params.month);
  }
  if (params?.due_status && params.due_status !== "all") {
    sp.set("due_status", params.due_status);
  }
  if (params?.page_size && Number.isSafeInteger(params.page_size)) {
    sp.set("page_size", String(params.page_size));
  }
  const qs = sp.toString();
  const base = `/api/vendor-finance/vendors/${encodeURIComponent(vendorId)}/entries`;
  return qs ? `${base}?${qs}` : base;
}

export function buildSingleEntryUrl(
  entryId: string,
  params?: { partner_kind?: VendorFinancePartnerKind | null },
): string {
  const base = `/api/vendor-finance/entries/${encodeURIComponent(entryId)}`;
  if (params?.partner_kind === "VENDOR" || params?.partner_kind === "COLLABORATOR") {
    return `${base}?partner_kind=${params.partner_kind}`;
  }
  return base;
}

export function buildReverseEntryUrl(entryId: string): string {
  return `/api/vendor-finance/entries/${encodeURIComponent(entryId)}/reverse`;
}

export function buildUpdateEntryTaxUrl(entryId: string): string {
  return `/api/vendor-finance/entries/${encodeURIComponent(entryId)}/tax`;
}

export function buildTaxSettlementsUrl(params?: {
  tax_type?: "all" | VendorFinanceTaxType;
  settlement_status?: VendorFinanceTaxLedgerStatusFilter;
  partner_kind?: VendorFinancePartnerKindFilter;
  partner_id?: string | null;
  project_id?: string | null;
  period_id?: string | null;
  from_date?: string | null;
  to_date?: string | null;
  limit?: number;
}): string {
  const sp = new URLSearchParams();
  if (params?.tax_type && params.tax_type !== "all") {
    sp.set("tax_type", params.tax_type);
  }
  if (params?.settlement_status) {
    sp.set("settlement_status", params.settlement_status);
  }
  if (params?.partner_kind && params.partner_kind !== "ALL") {
    sp.set("partner_kind", params.partner_kind);
  }
  if (params?.partner_id && isCanonicalUiVendorId(params.partner_id)) {
    sp.set("partner_id", params.partner_id);
  }
  if (params?.project_id && isCanonicalUiProjectId(params.project_id)) {
    sp.set("project_id", params.project_id);
  }
  if (params?.period_id && isUuidString(params.period_id)) {
    sp.set("period_id", params.period_id.toLowerCase());
  }
  if (params?.from_date && params?.to_date) {
    sp.set("from_date", params.from_date);
    sp.set("to_date", params.to_date);
  }
  if (params?.limit && Number.isSafeInteger(params.limit) && params.limit >= 1) {
    sp.set("limit", String(Math.min(params.limit, 200)));
  }
  const qs = sp.toString();
  return qs ? `/api/vendor-finance/tax-settlements?${qs}` : "/api/vendor-finance/tax-settlements";
}

export function buildReverseTaxSettlementUrl(settlementId: string): string {
  return `/api/vendor-finance/tax-settlements/${encodeURIComponent(settlementId)}/reverse`;
}

export function buildVendorReconciliationsUrl(
  vendorId: string,
  params?: {
    partner_kind?: VendorFinancePartnerKind | null;
    page?: number;
    page_size?: number;
    project_id?: string | null;
    accountant_ref?: string | null;
    ledger_scope?: VendorFinanceLedgerScope | null;
    contract_type?: VendorFinanceContractType | null;
  },
): string {
  const sp = new URLSearchParams();
  if (params?.partner_kind === "VENDOR" || params?.partner_kind === "COLLABORATOR") {
    sp.set("partner_kind", params.partner_kind);
  }
  if (params?.ledger_scope) {
    sp.set("ledger_scope", params.ledger_scope);
  }
  if (params?.project_id && isCanonicalUiProjectId(params.project_id)) {
    sp.set("project_id", params.project_id);
  }
  if (params?.accountant_ref && isUuidString(params.accountant_ref)) {
    sp.set("accountant_ref", params.accountant_ref.toLowerCase());
  }
  if (params?.contract_type) {
    sp.set("contract_type", params.contract_type);
  }
  if (params?.page && Number.isSafeInteger(params.page) && params.page > 1) {
    sp.set("page", String(params.page));
  }
  if (params?.page_size && Number.isSafeInteger(params.page_size)) {
    sp.set("page_size", String(params.page_size));
  }
  const qs = sp.toString();
  const base = `/api/vendor-finance/vendors/${encodeURIComponent(vendorId)}/reconciliations`;
  return qs ? `${base}?${qs}` : base;
}

export function buildClassifySubLedgerUrl(vendorId: string): string {
  return `/api/vendor-finance/vendors/${encodeURIComponent(vendorId)}/classify-contract-type`;
}

export function buildUpdatePartnerTaxTypeUrl(partnerId: string): string {
  return `/api/vendor-finance/vendors/${encodeURIComponent(partnerId)}/tax-type`;
}

type MonthlyReportUrlParams = {
  period_mode?: "period" | "month" | "custom" | "all" | null;
  month?: string | null;
  period_id?: string | null;
  from_date?: string | null;
  to_date?: string | null;
  project_id?: string | null;
  accountant_ref?: string | null;
  vendor_id?: string | null;
  partner_id?: string | null;
  partner_kind?: VendorFinancePartnerKindFilter;
  tax_type?: VendorFinanceTaxTypeFilter;
  tax_status?: VendorFinanceMonthlyTaxStatusFilter;
  contract_type?: VendorFinanceContractTypeFilter;
  group_by?: VendorFinanceGroupBy;
  include_tax?: boolean;
};

function buildMonthlyReportQueryString(params: MonthlyReportUrlParams): string {
  const sp = new URLSearchParams();
  if (params.period_mode === "all") {
    sp.set("period_mode", "all");
  } else if (params.period_id && isUuidString(params.period_id)) {
    sp.set("period_id", params.period_id.toLowerCase());
  } else if (params.from_date && params.to_date) {
    sp.set("from_date", params.from_date);
    sp.set("to_date", params.to_date);
  } else if (params.month && params.month.trim()) {
    sp.set("month", params.month.trim());
  }
  if (params.project_id && isCanonicalUiProjectId(params.project_id)) {
    sp.set("project_id", params.project_id);
  }
  if (params.accountant_ref && isUuidString(params.accountant_ref)) {
    sp.set("accountant_ref", params.accountant_ref.toLowerCase());
  }
  if (params.partner_id && isCanonicalUiVendorId(params.partner_id)) {
    sp.set("partner_id", params.partner_id);
  } else if (params.vendor_id && isCanonicalUiVendorId(params.vendor_id)) {
    sp.set("vendor_id", params.vendor_id);
  }
  if (params.partner_kind && params.partner_kind !== "ALL") {
    sp.set("partner_kind", params.partner_kind);
  }
  if (params.tax_type && params.tax_type !== "all") {
    sp.set("tax_type", params.tax_type);
  }
  if (params.tax_status && params.tax_status !== "all") {
    sp.set("tax_status", params.tax_status);
  }
  if (params.contract_type && params.contract_type !== "all") {
    sp.set("contract_type", params.contract_type);
  }
  if (params.group_by && params.group_by !== "partner") {
    sp.set("group_by", params.group_by);
  }
  if (params.include_tax !== undefined) {
    sp.set("include_tax", params.include_tax ? "true" : "false");
  }
  return sp.toString();
}

export function buildMonthlyReportUrl(params: MonthlyReportUrlParams): string {
  return `/api/vendor-finance/reports/monthly?${buildMonthlyReportQueryString(params)}`;
}

export function buildMonthlyReportExportUrl(params: MonthlyReportUrlParams): string {
  return `/api/vendor-finance/reports/monthly/export?${buildMonthlyReportQueryString(params)}`;
}

export function buildAdminProjectAccountantsUrl(params?: {
  search?: string | null;
  include_history?: boolean;
  page?: number;
  page_size?: number;
}): string {
  const sp = new URLSearchParams();
  if (params?.search !== undefined && params.search !== null) {
    const trimmed = params.search.trim();
    if (trimmed.length > 0) {
      sp.set("search", trimmed.slice(0, VFIN_UI_MAX_SEARCH_LENGTH));
    }
  }
  if (params?.include_history) {
    sp.set("include_history", "true");
  }
  if (params?.page && Number.isSafeInteger(params.page) && params.page > 1) {
    sp.set("page", String(params.page));
  }
  if (params?.page_size && Number.isSafeInteger(params.page_size)) {
    sp.set("page_size", String(params.page_size));
  }
  const qs = sp.toString();
  return qs
    ? `/api/vendor-finance/admin/project-accountants?${qs}`
    : "/api/vendor-finance/admin/project-accountants";
}

export function buildAdminEndProjectAccountantUrl(assignmentId: string): string {
  return `/api/vendor-finance/admin/project-accountants/${encodeURIComponent(assignmentId)}/end`;
}

export function buildAdminGlobalRolesUrl(params?: {
  search?: string | null;
  include_history?: boolean;
  page?: number;
  page_size?: number;
}): string {
  const sp = new URLSearchParams();
  if (params?.search !== undefined && params.search !== null) {
    const trimmed = params.search.trim();
    if (trimmed.length > 0) {
      sp.set("search", trimmed.slice(0, VFIN_UI_MAX_SEARCH_LENGTH));
    }
  }
  if (params?.include_history) {
    sp.set("include_history", "true");
  }
  if (params?.page && Number.isSafeInteger(params.page) && params.page > 1) {
    sp.set("page", String(params.page));
  }
  if (params?.page_size && Number.isSafeInteger(params.page_size)) {
    sp.set("page_size", String(params.page_size));
  }
  const qs = sp.toString();
  return qs
    ? `/api/vendor-finance/admin/global-roles?${qs}`
    : "/api/vendor-finance/admin/global-roles";
}

export function buildAdminEndGlobalRoleUrl(roleGrantId: string): string {
  return `/api/vendor-finance/admin/global-roles/${encodeURIComponent(roleGrantId)}/end`;
}

export function buildReserveEvidenceUrl(): string {
  return "/api/vendor-finance/evidence/reserve";
}

export function buildFinalizeEvidenceUrl(evidenceId: string): string {
  return `/api/vendor-finance/evidence/${encodeURIComponent(evidenceId)}/finalize`;
}

export function buildDownloadEvidenceUrl(evidenceId: string): string {
  return `/api/vendor-finance/evidence/${encodeURIComponent(evidenceId)}/download`;
}

export function buildVendorExportUrl(params?: {
  search?: string | null;
  active?: VendorFinanceActiveFilter;
  balance_filter?: VendorFinanceBalanceFilter;
  project_id?: string | null;
  accountant_ref?: string | null;
  ledger_scope?: VendorFinanceLedgerScopeFilter;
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
  include_tax?: boolean;
}): string {
  const sp = new URLSearchParams();
  if (params?.search !== undefined && params.search !== null) {
    const trimmed = params.search.trim();
    if (trimmed.length > 0) {
      sp.set("search", trimmed.slice(0, VFIN_UI_MAX_SEARCH_LENGTH));
    }
  }
  if (params?.active && params.active !== "all") {
    sp.set("active", params.active);
  }
  if (params?.balance_filter && params.balance_filter !== "all") {
    sp.set("balance_filter", params.balance_filter);
  }
  if (params?.project_id && isCanonicalUiProjectId(params.project_id)) {
    sp.set("project_id", params.project_id);
  }
  if (params?.accountant_ref && isUuidString(params.accountant_ref)) {
    sp.set("accountant_ref", params.accountant_ref.toLowerCase());
  }
  if (params?.ledger_scope && params.ledger_scope !== "all") {
    sp.set("ledger_scope", params.ledger_scope);
  }
  if (params?.contract_type && params.contract_type !== "all") {
    sp.set("contract_type", params.contract_type);
  }
  if (params?.partner_kind && params.partner_kind !== "ALL") {
    sp.set("partner_kind", params.partner_kind);
  }
  if (params?.tax_type && params.tax_type !== "all") {
    sp.set("tax_type", params.tax_type);
  }
  if (params?.group_by && params.group_by !== "partner") {
    sp.set("group_by", params.group_by);
  }
  if (params?.overdue_only) {
    sp.set("overdue_only", "true");
  }
  appendVendorListPeriodParams(sp, params);
  const qs = sp.toString();
  return qs ? `/api/vendor-finance/vendors/export?${qs}` : "/api/vendor-finance/vendors/export";
}

export function buildEntriesBatchPreviewUrl(): string {
  return "/api/vendor-finance/entries/batch/preview";
}

export function buildEntriesBatchRecordUrl(): string {
  return "/api/vendor-finance/entries/batch";
}

export function buildEntriesBatchTemplateUrl(): string {
  return "/api/vendor-finance/entries/batch/template";
}

export function buildVendorSharedAdvancesUrl(
  vendorId: string,
  params?: {
    partner_kind?: VendorFinancePartnerKind | null;
    cursor?: string | null;
    movement_type?: VendorFinanceSharedAdvanceMovementType | null;
    page_size?: number;
  },
): string {
  const sp = new URLSearchParams();
  if (params?.partner_kind === "VENDOR" || params?.partner_kind === "COLLABORATOR") {
    sp.set("partner_kind", params.partner_kind);
  }
  if (params?.cursor) {
    sp.set("cursor", params.cursor);
  }
  if (params?.movement_type) {
    sp.set("movement_type", params.movement_type);
  }
  if (params?.page_size && Number.isSafeInteger(params.page_size)) {
    sp.set("page_size", String(params.page_size));
  }
  const qs = sp.toString();
  const base = `/api/vendor-finance/vendors/${encodeURIComponent(vendorId)}/shared-advances`;
  return qs ? `${base}?${qs}` : base;
}

export function buildFundVendorSharedAdvanceUrl(vendorId: string): string {
  return `/api/vendor-finance/vendors/${encodeURIComponent(vendorId)}/shared-advances/fund`;
}

export function buildRecordVendorRefundUrl(vendorId: string): string {
  return `/api/vendor-finance/vendors/${encodeURIComponent(vendorId)}/shared-advances/refund`;
}

export function buildApplyVendorSharedAdvanceOffsetUrl(vendorId: string): string {
  return `/api/vendor-finance/vendors/${encodeURIComponent(vendorId)}/shared-advances/apply-offset`;
}

export function buildRecordVendorPaymentWithOffsetUrl(vendorId: string): string {
  return `/api/vendor-finance/vendors/${encodeURIComponent(vendorId)}/shared-advances/settle-with-offset`;
}

export function buildReverseVendorSharedAdvanceMovementUrl(movementId: string): string {
  return `/api/vendor-finance/shared-advances/${encodeURIComponent(movementId)}/reverse`;
}

// -----------------------------------------------------------------------------
// 5. Client Request Builders (Strict Contract Parity, Zero Authority Fields)
// -----------------------------------------------------------------------------
export function createClientIdempotencyKey(): string {
  return globalThis.crypto.randomUUID().toLowerCase();
}

export function validateUiCalendarDate(
  raw: string,
): { ok: true; date: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!isRealCalendarDate(trimmed)) {
    return { ok: false, message: "Ngày thực hiện giao dịch không hợp lệ (định dạng YYYY-MM-DD)." };
  }
  const year = Number(trimmed.slice(0, 4));
  if (!Number.isInteger(year) || year < 1970 || year > 2999) {
    return { ok: false, message: "Năm của ngày thực hiện giao dịch phải nằm trong khoảng 1970–2999." };
  }
  return { ok: true, date: trimmed };
}

export function validateUiCalendarMonth(
  raw: string,
): { ok: true; month: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!CALENDAR_MONTH_REGEX.test(trimmed)) {
    return { ok: false, message: "Kỳ báo cáo tháng không hợp lệ (định dạng YYYY-MM)." };
  }
  const year = Number(trimmed.slice(0, 4));
  if (!Number.isInteger(year) || year < 1970 || year > 2999) {
    return { ok: false, message: "Năm của kỳ báo cáo tháng phải nằm trong khoảng 1970–2999." };
  }
  return { ok: true, month: trimmed };
}

export function validateUiReasonText(
  raw: string,
): { ok: true; reason: string } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed.length < 1) {
    return { ok: false, message: "Vui lòng nhập lý do ghi nhận." };
  }
  if (trimmed.length > VFIN_UI_MAX_REASON_LENGTH) {
    return {
      ok: false,
      message: `Lý do không được vượt quá ${VFIN_UI_MAX_REASON_LENGTH} ký tự.`,
    };
  }
  if (FORBIDDEN_TEXT_CONTROL_CHARS.test(trimmed)) {
    return { ok: false, message: "Lý do chứa ký tự điều khiển không hợp lệ." };
  }
  return { ok: true, reason: trimmed };
}

export function validateUiSearchInput(
  raw: string,
): { ok: true; search: string | null } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { ok: true, search: null };
  if (trimmed.length > VFIN_UI_MAX_SEARCH_LENGTH) {
    return {
      ok: false,
      message: `Từ khóa tìm kiếm không được vượt quá ${VFIN_UI_MAX_SEARCH_LENGTH} ký tự.`,
    };
  }
  if (FORBIDDEN_SINGLE_LINE_CONTROL_CHARS.test(trimmed)) {
    return { ok: false, message: "Từ khóa tìm kiếm chứa ký tự không hợp lệ." };
  }
  return { ok: true, search: trimmed };
}

export type BuiltJsonRequest<TBody> = {
  headers: Readonly<Record<string, string>>;
  body: TBody;
};

export function normalizeUiPartnerKindInput(
  partnerKind: string | null | undefined,
): VendorFinancePartnerKind {
  return partnerKind === "COLLABORATOR" ? "COLLABORATOR" : "VENDOR";
}

export function validateUiOptionalReferenceDoc(
  raw: string | null | undefined,
): { ok: true; value: string | null } | { ok: false; message: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: true, value: null };
  }
  if (trimmed.length > 120 || FORBIDDEN_SINGLE_LINE_CONTROL_CHARS.test(trimmed)) {
    return {
      ok: false,
      message: "Số chứng từ tham chiếu không hợp lệ (tối đa 120 ký tự, không chứa ký tự điều khiển).",
    };
  }
  return { ok: true, value: trimmed };
}

export function validateUiOptionalDueDate(input: {
  due_date?: string | null;
  effective_date: string;
  entry_type: string;
}): { ok: true; value: string | null } | { ok: false; message: string } {
  const raw = typeof input.due_date === "string" ? input.due_date.trim() : "";
  if (!raw) {
    return { ok: true, value: null };
  }
  if (!isDebtIncreasingEntryType(input.entry_type)) {
    return {
      ok: false,
      message:
        "Chỉ các bút toán làm tăng công nợ (Phát sinh nợ, Ghi nhận lương, Điều chỉnh tăng) mới được nhập Hạn phải trả.",
    };
  }
  const parsed = validateUiCalendarDate(raw);
  if (!parsed.ok) {
    return { ok: false, message: "Hạn phải trả không hợp lệ. Định dạng đúng là YYYY-MM-DD." };
  }
  if (parsed.date < input.effective_date) {
    return {
      ok: false,
      message: "Hạn phải trả không được trước Ngày thực hiện giao dịch.",
    };
  }
  return { ok: true, value: parsed.date };
}

export function buildRecordEntryRequest(input: {
  partner_kind?: VendorFinancePartnerKind;
  project_id: string;
  period_id: string;
  contract_type: string;
  entry_type: string;
  amount_input: string;
  effective_date: string;
  due_date?: string | null;
  reference_document_no?: string | null;
  reason: string;
  idempotency_key: string;
  allowed_entry_types?: readonly NormalVendorFinanceEntryType[];
  current_subledger_payable_minor?: string | null;
  apply_tax?: boolean;
  tax_rate_bps?: number | null;
  tax_amount_input?: string | null;
  settle_tax_immediately?: boolean;
}):
  | { ok: true; request: BuiltJsonRequest<RecordVendorFinanceEntryBody> }
  | { ok: false; message: string } {
  const partnerKind = normalizeUiPartnerKindInput(input.partner_kind);
  const trimmedProject = input.project_id.trim();
  if (!isCanonicalUiProjectId(trimmedProject)) {
    return { ok: false, message: "Vui lòng chọn dự án hợp lệ để ghi nhận bút toán." };
  }
  const trimmedPeriod = typeof input.period_id === "string" ? input.period_id.trim() : "";
  if (!trimmedPeriod || !isUuidString(trimmedPeriod)) {
    return { ok: false, message: "Vui lòng chọn Kỳ công nợ trước khi ghi nhận." };
  }
  const periodId = trimmedPeriod.toLowerCase();
  if (!(VFIN_UI_CLASSIFIED_CONTRACT_TYPES as readonly string[]).includes(input.contract_type)) {
    return {
      ok: false,
      message: "Vui lòng chọn loại hợp đồng (Thời vụ hoặc Chính thức) cho bút toán.",
    };
  }
  const contractType = input.contract_type as ClassifiedVendorFinanceContractType;
  if (!(VFIN_UI_NORMAL_ENTRY_TYPES as readonly string[]).includes(input.entry_type)) {
    return { ok: false, message: "Loại bút toán không hợp lệ." };
  }
  const entryType = input.entry_type as NormalVendorFinanceEntryType;
  if (input.allowed_entry_types && !input.allowed_entry_types.includes(entryType)) {
    return {
      ok: false,
      message: `Loại bút toán này không được phép áp dụng cho trạng thái ${formatPartnerKindLabelVi(partnerKind)} hiện tại.`,
    };
  }
  const amount = normalizePositiveVndInput(input.amount_input);
  if (!amount.ok) {
    return { ok: false, message: amount.message };
  }
  if (
    entryType === "PAYMENT_RECORDED" &&
    typeof input.current_subledger_payable_minor === "string" &&
    /^(?:0|-?[1-9][0-9]{0,18})$/.test(input.current_subledger_payable_minor)
  ) {
    const payable = BigInt(input.current_subledger_payable_minor);
    if (payable <= ZERO_BIGINT || amount.value > payable) {
      return {
        ok: false,
        message:
          "Số tiền thanh toán vượt quá công nợ phải trả hiện tại của sổ dự án và loại hợp đồng đã chọn.",
      };
    }
  }
  const effectiveDate = validateUiCalendarDate(input.effective_date);
  if (!effectiveDate.ok) {
    return { ok: false, message: effectiveDate.message };
  }
  const dueDate = validateUiOptionalDueDate({
    due_date: input.due_date,
    effective_date: effectiveDate.date,
    entry_type: entryType,
  });
  if (!dueDate.ok) {
    return { ok: false, message: dueDate.message };
  }
  const refDoc = validateUiOptionalReferenceDoc(input.reference_document_no);
  if (!refDoc.ok) {
    return { ok: false, message: refDoc.message };
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) {
    return { ok: false, message: reason.message };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();

  let taxPatch: Partial<
    Pick<
      RecordVendorFinanceEntryBody,
      "apply_tax" | "tax_rate_bps" | "tax_amount_minor" | "settle_tax_immediately"
    >
  > = {};
  if (
    input.apply_tax !== undefined ||
    input.tax_rate_bps !== undefined ||
    input.tax_amount_input !== undefined ||
    input.settle_tax_immediately !== undefined
  ) {
    if (!isTaxEligibleEntryType(entryType)) {
      if (input.apply_tax === true) {
        return {
          ok: false,
          message: "Loại bút toán này không áp dụng thuế phát sinh.",
        };
      }
    } else if (input.apply_tax === false) {
      taxPatch = {
        apply_tax: false,
        tax_rate_bps: 0,
        tax_amount_minor: "0",
        settle_tax_immediately: false,
      };
    } else {
      const resolvedRateBps: number | null | undefined = input.tax_rate_bps;
      if (resolvedRateBps !== undefined && resolvedRateBps !== null) {
        if (
          !Number.isSafeInteger(resolvedRateBps) ||
          resolvedRateBps < 0 ||
          resolvedRateBps > 10_000
        ) {
          return { ok: false, message: "% thuế phải từ 0% đến 100%." };
        }
      }
      let resolvedTaxMinor: string | null | undefined = undefined;
      if (typeof input.tax_amount_input === "string" && input.tax_amount_input.trim().length > 0) {
        const parsedTaxAmt = normalizeNonNegativeVndInput(input.tax_amount_input);
        if (!parsedTaxAmt.ok) {
          return { ok: false, message: `Tiền thuế: ${parsedTaxAmt.message}` };
        }
        resolvedTaxMinor = parsedTaxAmt.canonical;
      } else if (input.tax_amount_input === null) {
        resolvedTaxMinor = null;
      }
      taxPatch = {
        ...(input.apply_tax !== undefined ? { apply_tax: input.apply_tax } : {}),
        ...(resolvedRateBps !== undefined ? { tax_rate_bps: resolvedRateBps } : {}),
        ...(resolvedTaxMinor !== undefined ? { tax_amount_minor: resolvedTaxMinor } : {}),
        ...(input.settle_tax_immediately !== undefined
          ? { settle_tax_immediately: Boolean(input.settle_tax_immediately) }
          : {}),
      };
    }
  }

  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        partner_kind: partnerKind,
        project_id: trimmedProject,
        period_id: periodId,
        contract_type: contractType,
        entry_type: entryType,
        amount_minor: amount.canonical,
        effective_date: effectiveDate.date,
        due_date: dueDate.value,
        reference_document_no: refDoc.value,
        reason: reason.reason,
        idempotency_key: idem,
        ...taxPatch,
      },
    },
  };
}

export function buildReverseEntryRequest(input: {
  effective_date: string | null | undefined;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<ReverseVendorFinanceEntryBody> }
  | { ok: false; message: string } {
  let effectiveDate: string | null = null;
  if (typeof input.effective_date === "string" && input.effective_date.trim().length > 0) {
    const parsedDate = validateUiCalendarDate(input.effective_date);
    if (!parsedDate.ok) {
      return { ok: false, message: parsedDate.message };
    }
    effectiveDate = parsedDate.date;
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) {
    return { ok: false, message: reason.message };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        effective_date: effectiveDate,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildCreateAccountingPeriodRequest(input: {
  period_code?: string;
  label: string;
  start_date: string;
  end_date: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<CreateAccountingPeriodBody> }
  | { ok: false; message: string } {
  const label = input.label.trim();
  if (!label || label.length > 120 || FORBIDDEN_SINGLE_LINE_CONTROL_CHARS.test(label)) {
    return { ok: false, message: "Tên kỳ công nợ không hợp lệ (1-120 ký tự)." };
  }
  const startDate = validateUiCalendarDate(input.start_date);
  if (!startDate.ok) return { ok: false, message: `Ngày bắt đầu kỳ: ${startDate.message}` };
  const endDate = validateUiCalendarDate(input.end_date);
  if (!endDate.ok) return { ok: false, message: `Ngày kết thúc kỳ: ${endDate.message}` };
  if (endDate.date < startDate.date) {
    return { ok: false, message: "Ngày kết thúc kỳ công nợ phải từ ngày bắt đầu trở đi." };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        label,
        start_date: startDate.date,
        end_date: endDate.date,
        idempotency_key: idem,
      },
    },
  };
}

export function buildUpdateAccountingPeriodRequest(input: {
  expected_version: number;
  label: string;
  start_date: string;
  end_date: string;
  reason?: string | null;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<UpdateAccountingPeriodBody> }
  | { ok: false; message: string } {
  if (!Number.isSafeInteger(input.expected_version) || input.expected_version < 1) {
    return { ok: false, message: "Phiên bản kỳ công nợ (OCC) không hợp lệ." };
  }
  const label = input.label.trim();
  if (!label || label.length > 120 || FORBIDDEN_SINGLE_LINE_CONTROL_CHARS.test(label)) {
    return { ok: false, message: "Tên kỳ công nợ không hợp lệ (1-120 ký tự)." };
  }
  const startDate = validateUiCalendarDate(input.start_date);
  if (!startDate.ok) return { ok: false, message: `Ngày bắt đầu kỳ: ${startDate.message}` };
  const endDate = validateUiCalendarDate(input.end_date);
  if (!endDate.ok) return { ok: false, message: `Ngày kết thúc kỳ: ${endDate.message}` };
  if (endDate.date < startDate.date) {
    return { ok: false, message: "Ngày kết thúc kỳ công nợ phải từ ngày bắt đầu trở đi." };
  }
  const rawReason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (rawReason.length > VFIN_UI_MAX_REASON_LENGTH || FORBIDDEN_TEXT_CONTROL_CHARS.test(rawReason)) {
    return { ok: false, message: "Lý do sửa kỳ công nợ không hợp lệ." };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        expected_version: input.expected_version,
        label,
        start_date: startDate.date,
        end_date: endDate.date,
        reason: rawReason.length > 0 ? rawReason : null,
        idempotency_key: idem,
      },
    },
  };
}

export function buildDeleteAccountingPeriodRequest(input: {
  expected_version: number;
  reason?: string | null;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<DeleteAccountingPeriodBody> }
  | { ok: false; message: string } {
  if (!Number.isSafeInteger(input.expected_version) || input.expected_version < 1) {
    return { ok: false, message: "Phiên bản kỳ công nợ (OCC) không hợp lệ." };
  }
  const rawReason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (rawReason.length > VFIN_UI_MAX_REASON_LENGTH || FORBIDDEN_TEXT_CONTROL_CHARS.test(rawReason)) {
    return { ok: false, message: "Lý do xóa kỳ công nợ không hợp lệ." };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        expected_version: input.expected_version,
        reason: rawReason.length > 0 ? rawReason : null,
        idempotency_key: idem,
      },
    },
  };
}

export function buildCloseAccountingPeriodRequest(input: {
  expected_version: number;
  reason?: string | null;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<CloseAccountingPeriodBody> }
  | { ok: false; message: string } {
  if (!Number.isSafeInteger(input.expected_version) || input.expected_version < 1) {
    return { ok: false, message: "Phiên bản kỳ công nợ (OCC) không hợp lệ." };
  }
  const rawReason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (rawReason.length > VFIN_UI_MAX_REASON_LENGTH || FORBIDDEN_TEXT_CONTROL_CHARS.test(rawReason)) {
    return { ok: false, message: "Lý do khóa kỳ không hợp lệ." };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        expected_version: input.expected_version,
        reason: rawReason.length > 0 ? rawReason : null,
        idempotency_key: idem,
      },
    },
  };
}

export function buildReopenAccountingPeriodRequest(input: {
  expected_version: number;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<ReopenAccountingPeriodBody> }
  | { ok: false; message: string } {
  if (!Number.isSafeInteger(input.expected_version) || input.expected_version < 1) {
    return { ok: false, message: "Phiên bản kỳ công nợ (OCC) không hợp lệ." };
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) {
    return { ok: false, message: reason.message };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        expected_version: input.expected_version,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildCreateReconciliationRequest(input: {
  partner_kind?: VendorFinancePartnerKind;
  project_id: string;
  accountant_ref?: string | null;
  contract_type: string;
  as_of_date: string;
  confirmed_balance_input: string;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<CreateVendorReconciliationBody> }
  | { ok: false; message: string } {
  const partnerKind = normalizeUiPartnerKindInput(input.partner_kind);
  const trimmedProject = input.project_id.trim();
  if (!isCanonicalUiProjectId(trimmedProject)) {
    return { ok: false, message: "Vui lòng chọn dự án hợp lệ để đối soát số dư." };
  }
  let accountantRef: string | null = null;
  if (typeof input.accountant_ref === "string" && input.accountant_ref.trim().length > 0) {
    if (!isUuidString(input.accountant_ref.trim())) {
      return { ok: false, message: "Kế toán phụ trách sổ được chọn không hợp lệ." };
    }
    accountantRef = input.accountant_ref.trim().toLowerCase();
  }
  if (!(VFIN_UI_CONTRACT_TYPES as readonly string[]).includes(input.contract_type)) {
    return { ok: false, message: "Loại hợp đồng của sổ đối soát không hợp lệ." };
  }
  const contractType = input.contract_type as VendorFinanceContractType;
  const asOfDate = validateUiCalendarDate(input.as_of_date);
  if (!asOfDate.ok) {
    return { ok: false, message: asOfDate.message };
  }
  const confirmed = normalizeSignedVndInput(input.confirmed_balance_input);
  if (!confirmed.ok) {
    return { ok: false, message: confirmed.message };
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) {
    return { ok: false, message: reason.message };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        partner_kind: partnerKind,
        project_id: trimmedProject,
        accountant_ref: accountantRef,
        contract_type: contractType,
        as_of_date: asOfDate.date,
        confirmed_balance_minor: confirmed.canonical,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildClassifySubLedgerRequest(input: {
  partner_kind?: VendorFinancePartnerKind;
  project_id: string;
  accountant_ref?: string | null;
  target_contract_type: string;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<ClassifyVendorSubLedgerBody> }
  | { ok: false; message: string } {
  const partnerKind = normalizeUiPartnerKindInput(input.partner_kind);
  const trimmedProject = input.project_id.trim();
  if (!isCanonicalUiProjectId(trimmedProject)) {
    return { ok: false, message: "Vui lòng chọn dự án hợp lệ để phân loại sổ." };
  }
  let accountantRef: string | null = null;
  if (typeof input.accountant_ref === "string" && input.accountant_ref.trim().length > 0) {
    if (!isUuidString(input.accountant_ref.trim())) {
      return { ok: false, message: "Kế toán phụ trách sổ được chọn không hợp lệ." };
    }
    accountantRef = input.accountant_ref.trim().toLowerCase();
  }
  if (!(VFIN_UI_CLASSIFIED_CONTRACT_TYPES as readonly string[]).includes(input.target_contract_type)) {
    return {
      ok: false,
      message: "Vui lòng chọn loại hợp đồng đích hợp lệ (Thời vụ hoặc Chính thức).",
    };
  }
  const targetContractType = input.target_contract_type as ClassifiedVendorFinanceContractType;
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) {
    return { ok: false, message: reason.message };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        partner_kind: partnerKind,
        project_id: trimmedProject,
        accountant_ref: accountantRef,
        target_contract_type: targetContractType,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildUpdatePartnerTaxTypeRequest(input: {
  partner_kind?: VendorFinancePartnerKind;
  tax_type: VendorFinanceTaxType | null;
  default_tax_rate_bps?: number | null;
  reason?: string | null;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<UpdatePartnerTaxTypeBody> }
  | { ok: false; message: string } {
  const partnerKind = normalizeUiPartnerKindInput(input.partner_kind);
  if (input.tax_type !== null && input.tax_type !== "VAT" && input.tax_type !== "TNCN") {
    return {
      ok: false,
      message: "Loại thuế không hợp lệ (chỉ chấp nhận VAT, TNCN hoặc Chưa phân loại).",
    };
  }
  if (input.default_tax_rate_bps !== undefined && input.default_tax_rate_bps !== null) {
    if (
      !Number.isSafeInteger(input.default_tax_rate_bps) ||
      input.default_tax_rate_bps < 0 ||
      input.default_tax_rate_bps > 10_000
    ) {
      return { ok: false, message: "% thuế mặc định phải nằm trong khoảng 0% - 100%." };
    }
    if (input.tax_type === null && input.default_tax_rate_bps > 0) {
      return {
        ok: false,
        message: "Đối tác Chưa phân loại thuế không được đặt % thuế mặc định > 0%.",
      };
    }
  }
  let reason: string | null = null;
  if (typeof input.reason === "string" && input.reason.trim().length > 0) {
    const validated = validateUiReasonText(input.reason);
    if (!validated.ok) return validated;
    if (validated.reason.length > 500) {
      return { ok: false, message: "Lý do không được vượt quá 500 ký tự." };
    }
    reason = validated.reason;
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        partner_kind: partnerKind,
        tax_type: input.tax_type,
        ...(input.default_tax_rate_bps !== undefined
          ? { default_tax_rate_bps: input.default_tax_rate_bps }
          : {}),
        reason,
      },
    },
  };
}

export function buildUpdateEntryTaxRequest(input: {
  apply_tax: boolean;
  tax_rate_bps?: number | null;
  tax_amount_input?: string | null;
  settle_tax_immediately?: boolean;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<UpdateVendorFinanceEntryTaxBody> }
  | { ok: false; message: string } {
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) return reason;
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();

  let taxRateBps: number | null = null;
  let taxAmountMinor: string | null = null;
  if (input.apply_tax) {
    if (input.tax_rate_bps !== undefined && input.tax_rate_bps !== null) {
      if (
        !Number.isSafeInteger(input.tax_rate_bps) ||
        input.tax_rate_bps < 0 ||
        input.tax_rate_bps > 10_000
      ) {
        return { ok: false, message: "% thuế phải nằm trong khoảng 0% - 100%." };
      }
      taxRateBps = input.tax_rate_bps;
    }
    if (typeof input.tax_amount_input === "string" && input.tax_amount_input.trim().length > 0) {
      const parsedTaxAmt = normalizeNonNegativeVndInput(input.tax_amount_input);
      if (!parsedTaxAmt.ok) {
        return { ok: false, message: `Tiền thuế: ${parsedTaxAmt.message}` };
      }
      taxAmountMinor = parsedTaxAmt.canonical;
    }
  } else {
    taxRateBps = 0;
    taxAmountMinor = "0";
  }

  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        apply_tax: input.apply_tax,
        tax_rate_bps: taxRateBps,
        tax_amount_minor: taxAmountMinor,
        settle_tax_immediately: input.apply_tax ? Boolean(input.settle_tax_immediately) : false,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildSettleTaxEntriesRequest(input: {
  tax_type: VendorFinanceTaxType;
  entry_ids: readonly string[];
  paid_date: string;
  period_id?: string | null;
  reference_document_no?: string | null;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<SettleTaxEntriesBody> }
  | { ok: false; message: string } {
  if (input.tax_type !== "VAT" && input.tax_type !== "TNCN") {
    return { ok: false, message: "Loại thuế cần thanh toán / nộp không hợp lệ." };
  }
  const uniqueIds = Array.from(
    new Set(
      input.entry_ids
        .map((id) => (typeof id === "string" ? id.trim().toLowerCase() : ""))
        .filter((id) => isUuidString(id)),
    ),
  );
  if (uniqueIds.length < 1) {
    return { ok: false, message: "Vui lòng chọn ít nhất 1 chứng từ có thuế chưa thanh toán." };
  }
  if (uniqueIds.length > 200) {
    return { ok: false, message: "Mỗi đợt tất toán thuế hỗ trợ tối đa 200 chứng từ." };
  }
  const paidDate = validateUiCalendarDate(input.paid_date);
  if (!paidDate.ok) {
    return { ok: false, message: `Ngày thanh toán / nộp thuế: ${paidDate.message}` };
  }
  let periodId: string | null = null;
  if (typeof input.period_id === "string" && input.period_id.trim().length > 0) {
    if (!isUuidString(input.period_id.trim())) {
      return { ok: false, message: "Kỳ công nợ hạch toán thuế không hợp lệ." };
    }
    periodId = input.period_id.trim().toLowerCase();
  }
  const refDoc = validateUiOptionalReferenceDoc(input.reference_document_no);
  if (!refDoc.ok) return refDoc;
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) return reason;
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        tax_type: input.tax_type,
        entry_ids: uniqueIds,
        paid_date: paidDate.date,
        period_id: periodId,
        reference_document_no: refDoc.value,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildReverseTaxSettlementRequest(input: {
  paid_date?: string | null;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<ReverseTaxSettlementBody> }
  | { ok: false; message: string } {
  let paidDate: string | null = null;
  if (typeof input.paid_date === "string" && input.paid_date.trim().length > 0) {
    const parsedDate = validateUiCalendarDate(input.paid_date);
    if (!parsedDate.ok) return parsedDate;
    paidDate = parsedDate.date;
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) return reason;
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        paid_date: paidDate,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

function resolveVendorFinanceUiToday(authorizationDate?: string | null): string {
  if (typeof authorizationDate === "string") {
    const parsed = validateUiCalendarDate(authorizationDate);
    if (parsed.ok) return parsed.date;
  }
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

export function buildAssignProjectAccountantRequest(input: {
  project_id: string;
  accountant_ref: string;
  valid_from?: string | null;
  authorization_date?: string | null;
  expected_version: number;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<AssignProjectAccountantBody> }
  | { ok: false; message: string } {
  const trimmedProject = input.project_id.trim();
  if (!isCanonicalUiProjectId(trimmedProject)) {
    return { ok: false, message: "Mã dự án không hợp lệ." };
  }
  if (!isUuidString(input.accountant_ref)) {
    return { ok: false, message: "Vui lòng chọn kế toán phụ trách thuộc Phòng Kế toán." };
  }
  const businessToday = resolveVendorFinanceUiToday(input.authorization_date);
  let validFrom: string | null = null;
  if (typeof input.valid_from === "string" && input.valid_from.trim().length > 0) {
    const parsedDate = validateUiCalendarDate(input.valid_from);
    if (!parsedDate.ok) return { ok: false, message: parsedDate.message };
    if (parsedDate.date > businessToday) {
      return {
        ok: false,
        message: `Ngày bắt đầu hiệu lực không được vượt quá ngày nghiệp vụ hiện tại (${businessToday}).`,
      };
    }
    if (parsedDate.date < businessToday) {
      return {
        ok: false,
        message: `Ngày bắt đầu hiệu lực không được ở quá khứ so với ngày nghiệp vụ hiện tại (${businessToday}).`,
      };
    }
    validFrom = parsedDate.date;
  }
  if (!Number.isSafeInteger(input.expected_version) || input.expected_version < 0) {
    return { ok: false, message: "Phiên bản phân công (OCC) không hợp lệ." };
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) return { ok: false, message: reason.message };
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        project_id: trimmedProject,
        accountant_ref: input.accountant_ref.toLowerCase(),
        valid_from: validFrom,
        expected_version: input.expected_version,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildEndProjectAccountantRequest(input: {
  expected_version: number;
  valid_to?: string | null;
  authorization_date?: string | null;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<EndProjectAccountantBody> }
  | { ok: false; message: string } {
  if (!Number.isSafeInteger(input.expected_version) || input.expected_version < 1) {
    return { ok: false, message: "Phiên bản phân công (OCC) không hợp lệ." };
  }
  const businessToday = resolveVendorFinanceUiToday(input.authorization_date);
  let validTo: string | null = null;
  if (typeof input.valid_to === "string" && input.valid_to.trim().length > 0) {
    const parsedDate = validateUiCalendarDate(input.valid_to);
    if (!parsedDate.ok) return { ok: false, message: parsedDate.message };
    if (parsedDate.date > businessToday) {
      return {
        ok: false,
        message: `Ngày kết thúc hiệu lực không được vượt quá ngày nghiệp vụ hiện tại (${businessToday}).`,
      };
    }
    if (parsedDate.date < businessToday) {
      return {
        ok: false,
        message: `Ngày kết thúc hiệu lực không được ở quá khứ so với ngày nghiệp vụ hiện tại (${businessToday}).`,
      };
    }
    validTo = parsedDate.date;
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) return { ok: false, message: reason.message };
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        expected_version: input.expected_version,
        valid_to: validTo,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildAssignGlobalRoleRequest(input: {
  account_ref: string;
  role_code: string;
  valid_from?: string | null;
  authorization_date?: string | null;
  expected_version: number;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<AssignGlobalRoleBody> }
  | { ok: false; message: string } {
  if (!isUuidString(input.account_ref)) {
    return { ok: false, message: "Vui lòng chọn tài khoản hợp lệ để cấp vai trò." };
  }
  if (!(VFIN_UI_GLOBAL_ROLE_CODES as readonly string[]).includes(input.role_code)) {
    return { ok: false, message: "Mã vai trò tài chính toàn cục không hợp lệ." };
  }
  const businessToday = resolveVendorFinanceUiToday(input.authorization_date);
  let validFrom: string | null = null;
  if (typeof input.valid_from === "string" && input.valid_from.trim().length > 0) {
    const parsedDate = validateUiCalendarDate(input.valid_from);
    if (!parsedDate.ok) return { ok: false, message: parsedDate.message };
    if (parsedDate.date > businessToday) {
      return {
        ok: false,
        message: `Ngày bắt đầu hiệu lực không được vượt quá ngày nghiệp vụ hiện tại (${businessToday}).`,
      };
    }
    if (parsedDate.date < businessToday) {
      return {
        ok: false,
        message: `Ngày bắt đầu hiệu lực không được ở quá khứ so với ngày nghiệp vụ hiện tại (${businessToday}).`,
      };
    }
    validFrom = parsedDate.date;
  }
  if (!Number.isSafeInteger(input.expected_version) || input.expected_version < 0) {
    return { ok: false, message: "Phiên bản cấp vai trò (OCC) không hợp lệ." };
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) return { ok: false, message: reason.message };
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        account_ref: input.account_ref.toLowerCase(),
        role_code: input.role_code as VendorFinanceGlobalRoleCode,
        valid_from: validFrom,
        expected_version: input.expected_version,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildEndGlobalRoleRequest(input: {
  expected_version: number;
  valid_to?: string | null;
  authorization_date?: string | null;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<EndGlobalRoleBody> }
  | { ok: false; message: string } {
  return buildEndProjectAccountantRequest(input);
}

export function buildReserveEvidenceRequest(input: {
  target_kind: VendorFinanceEvidenceTargetKind;
  target_id: string;
  mime_type: VendorFinanceEvidenceMimeType;
  size_bytes: number;
  checksum_sha256: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<ReserveVendorFinanceEvidenceBody> }
  | { ok: false; message: string } {
  if (!(VFIN_UI_EVIDENCE_TARGET_KINDS as readonly string[]).includes(input.target_kind)) {
    return { ok: false, message: "Đối tượng đính kèm bằng chứng không hợp lệ." };
  }
  if (!isUuidString(input.target_id)) {
    return { ok: false, message: "Mã bút toán/đối soát để đính kèm ảnh không hợp lệ." };
  }
  if (!(VFIN_UI_EVIDENCE_MIME_TYPES as readonly string[]).includes(input.mime_type)) {
    return { ok: false, message: "Ảnh bằng chứng chỉ hỗ trợ định dạng JPEG hoặc PNG." };
  }
  if (
    !Number.isSafeInteger(input.size_bytes) ||
    input.size_bytes < 1 ||
    input.size_bytes > VFIN_UI_EVIDENCE_MAX_BYTES
  ) {
    return { ok: false, message: "Dung lượng ảnh bằng chứng phải từ 1 byte đến tối đa 10 MB." };
  }
  if (!SHA256_HEX_REGEX.test(input.checksum_sha256)) {
    return { ok: false, message: "Mã băm kiểm tra toàn vẹn ảnh (SHA-256) không hợp lệ." };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        target_kind: input.target_kind,
        target_id: input.target_id.toLowerCase(),
        mime_type: input.mime_type,
        size_bytes: input.size_bytes,
        checksum_sha256: input.checksum_sha256.toLowerCase(),
        idempotency_key: idem,
      },
    },
  };
}

export function buildFinalizeEvidenceRequest(): BuiltJsonRequest<Record<string, never>> {
  return {
    headers: { "Content-Type": "application/json" },
    body: {},
  };
}

export function buildFundSharedAdvanceRequest(input: {
  partner_kind?: VendorFinancePartnerKind;
  amount_input: string;
  effective_date: string;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<FundSharedAdvanceBody> }
  | { ok: false; message: string } {
  const partnerKind = normalizeUiPartnerKindInput(input.partner_kind);
  const amount = normalizePositiveVndInput(input.amount_input);
  if (!amount.ok) {
    return { ok: false, message: amount.message };
  }
  const effectiveDate = validateUiCalendarDate(input.effective_date);
  if (!effectiveDate.ok) {
    return { ok: false, message: effectiveDate.message };
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) {
    return { ok: false, message: reason.message };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        partner_kind: partnerKind,
        amount_minor: amount.canonical,
        effective_date: effectiveDate.date,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildRecordVendorRefundRequest(input: {
  partner_kind?: VendorFinancePartnerKind;
  amount_input: string;
  effective_date: string;
  reason: string;
  idempotency_key: string;
  available_shared_advance_minor?: string | null;
}):
  | { ok: true; request: BuiltJsonRequest<RecordVendorRefundBody> }
  | { ok: false; message: string } {
  const partnerKind = normalizeUiPartnerKindInput(input.partner_kind);
  const amount = normalizePositiveVndInput(input.amount_input);
  if (!amount.ok) {
    return { ok: false, message: amount.message };
  }
  if (
    typeof input.available_shared_advance_minor === "string" &&
    /^(?:0|[1-9][0-9]{0,18})$/.test(input.available_shared_advance_minor)
  ) {
    const avail = BigInt(input.available_shared_advance_minor);
    if (amount.value > avail) {
      return {
        ok: false,
        message: `Số tiền hoàn ứng vượt quá số dư ứng dùng chung hiện tại của ${formatPartnerKindLabelVi(partnerKind)}.`,
      };
    }
  }
  const effectiveDate = validateUiCalendarDate(input.effective_date);
  if (!effectiveDate.ok) {
    return { ok: false, message: effectiveDate.message };
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) {
    return { ok: false, message: reason.message };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        partner_kind: partnerKind,
        amount_minor: amount.canonical,
        effective_date: effectiveDate.date,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildApplySharedAdvanceOffsetRequest(input: {
  partner_kind?: VendorFinancePartnerKind;
  project_id: string;
  period_id?: string | null;
  contract_type: string;
  amount_input: string;
  effective_date: string;
  reference_document_no?: string | null;
  reason: string;
  idempotency_key: string;
  available_shared_advance_minor?: string | null;
  current_subledger_payable_minor?: string | null;
}):
  | { ok: true; request: BuiltJsonRequest<ApplySharedAdvanceOffsetBody> }
  | { ok: false; message: string } {
  const partnerKind = normalizeUiPartnerKindInput(input.partner_kind);
  const trimmedProject = input.project_id.trim();
  if (!isCanonicalUiProjectId(trimmedProject)) {
    return { ok: false, message: "Vui lòng chọn dự án hợp lệ để khấu trừ ứng." };
  }
  const rawPeriod = typeof input.period_id === "string" ? input.period_id.trim() : "";
  if (rawPeriod && !isUuidString(rawPeriod)) {
    return { ok: false, message: "Kỳ công nợ được chọn không hợp lệ." };
  }
  const periodId = rawPeriod ? rawPeriod.toLowerCase() : null;
  if (!(VFIN_UI_CLASSIFIED_CONTRACT_TYPES as readonly string[]).includes(input.contract_type)) {
    return {
      ok: false,
      message: "Chỉ sổ đã phân loại hợp đồng (Thời vụ hoặc Chính thức) mới được khấu trừ ứng.",
    };
  }
  const contractType = input.contract_type as ClassifiedVendorFinanceContractType;
  const amount = normalizePositiveVndInput(input.amount_input);
  if (!amount.ok) {
    return { ok: false, message: amount.message };
  }
  if (
    typeof input.available_shared_advance_minor === "string" &&
    /^(?:0|[1-9][0-9]{0,18})$/.test(input.available_shared_advance_minor)
  ) {
    const avail = BigInt(input.available_shared_advance_minor);
    if (amount.value > avail) {
      return {
        ok: false,
        message: `Số tiền khấu trừ vượt quá số dư ứng dùng chung hiện tại của ${formatPartnerKindLabelVi(partnerKind)}.`,
      };
    }
  }
  if (
    typeof input.current_subledger_payable_minor === "string" &&
    /^(?:0|-?[1-9][0-9]{0,18})$/.test(input.current_subledger_payable_minor)
  ) {
    const payable = BigInt(input.current_subledger_payable_minor);
    if (payable <= ZERO_BIGINT || amount.value > payable) {
      return {
        ok: false,
        message:
          "Số tiền khấu trừ vượt quá công nợ phải trả hiện tại của sổ dự án và loại hợp đồng đã chọn.",
      };
    }
  }
  const effectiveDate = validateUiCalendarDate(input.effective_date);
  if (!effectiveDate.ok) {
    return { ok: false, message: effectiveDate.message };
  }
  const refDoc = validateUiOptionalReferenceDoc(input.reference_document_no);
  if (!refDoc.ok) {
    return { ok: false, message: refDoc.message };
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) {
    return { ok: false, message: reason.message };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        partner_kind: partnerKind,
        project_id: trimmedProject,
        period_id: periodId,
        contract_type: contractType,
        amount_minor: amount.canonical,
        effective_date: effectiveDate.date,
        reference_document_no: refDoc.value,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildRecordPaymentWithOffsetRequest(input: {
  partner_kind?: VendorFinancePartnerKind;
  project_id: string;
  period_id: string;
  contract_type: string;
  payment_amount_input: string;
  offset_amount_input: string;
  effective_date: string;
  reference_document_no?: string | null;
  reason: string;
  idempotency_key: string;
  available_shared_advance_minor?: string | null;
  current_subledger_payable_minor?: string | null;
}):
  | { ok: true; request: BuiltJsonRequest<RecordPaymentWithOffsetBody> }
  | { ok: false; message: string } {
  const partnerKind = normalizeUiPartnerKindInput(input.partner_kind);
  const trimmedProject = input.project_id.trim();
  if (!isCanonicalUiProjectId(trimmedProject)) {
    return { ok: false, message: "Vui lòng chọn dự án hợp lệ để thanh toán và khấu trừ ứng." };
  }
  const trimmedPeriod = typeof input.period_id === "string" ? input.period_id.trim() : "";
  if (!trimmedPeriod || !isUuidString(trimmedPeriod)) {
    return { ok: false, message: "Vui lòng chọn Kỳ công nợ trước khi ghi nhận." };
  }
  const periodId = trimmedPeriod.toLowerCase();
  if (!(VFIN_UI_CLASSIFIED_CONTRACT_TYPES as readonly string[]).includes(input.contract_type)) {
    return {
      ok: false,
      message: "Chỉ sổ đã phân loại hợp đồng (Thời vụ hoặc Chính thức) mới được thanh toán và khấu trừ ứng.",
    };
  }
  const contractType = input.contract_type as ClassifiedVendorFinanceContractType;
  const paymentAmount = normalizePositiveVndInput(input.payment_amount_input);
  if (!paymentAmount.ok) {
    return { ok: false, message: `Số tiền trả TM/CK: ${paymentAmount.message}` };
  }
  const offsetAmount = normalizePositiveVndInput(input.offset_amount_input);
  if (!offsetAmount.ok) {
    return { ok: false, message: `Số tiền khấu trừ ứng: ${offsetAmount.message}` };
  }
  const totalAmount = paymentAmount.value + offsetAmount.value;
  if (totalAmount > VFIN_UI_PG_BIGINT_MAX) {
    return {
      ok: false,
      message: "Tổng số tiền thanh toán và khấu trừ vượt quá giới hạn hệ thống.",
    };
  }
  if (
    typeof input.available_shared_advance_minor === "string" &&
    /^(?:0|[1-9][0-9]{0,18})$/.test(input.available_shared_advance_minor)
  ) {
    const avail = BigInt(input.available_shared_advance_minor);
    if (offsetAmount.value > avail) {
      return {
        ok: false,
        message: `Số tiền khấu trừ vượt quá số dư ứng dùng chung hiện tại của ${formatPartnerKindLabelVi(partnerKind)}.`,
      };
    }
  }
  if (
    typeof input.current_subledger_payable_minor === "string" &&
    /^(?:0|-?[1-9][0-9]{0,18})$/.test(input.current_subledger_payable_minor)
  ) {
    const payable = BigInt(input.current_subledger_payable_minor);
    if (payable <= ZERO_BIGINT || totalAmount > payable) {
      return {
        ok: false,
        message:
          "Tổng tiền trả TM/CK và khấu trừ ứng vượt quá công nợ phải trả hiện tại của sổ dự án và loại hợp đồng đã chọn.",
      };
    }
  }
  const effectiveDate = validateUiCalendarDate(input.effective_date);
  if (!effectiveDate.ok) {
    return { ok: false, message: effectiveDate.message };
  }
  const refDoc = validateUiOptionalReferenceDoc(input.reference_document_no);
  if (!refDoc.ok) {
    return { ok: false, message: refDoc.message };
  }
  const reason = validateUiReasonText(input.reason);
  if (!reason.ok) {
    return { ok: false, message: reason.message };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Mã chống gửi trùng (Idempotency-Key) không hợp lệ." };
  }
  const idem = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": idem,
      },
      body: {
        partner_kind: partnerKind,
        project_id: trimmedProject,
        period_id: periodId,
        contract_type: contractType,
        payment_amount_minor: paymentAmount.canonical,
        offset_amount_minor: offsetAmount.canonical,
        effective_date: effectiveDate.date,
        reference_document_no: refDoc.value,
        reason: reason.reason,
        idempotency_key: idem,
      },
    },
  };
}

export function buildReverseSharedAdvanceMovementRequest(input: {
  effective_date: string | null | undefined;
  reason: string;
  idempotency_key: string;
}):
  | { ok: true; request: BuiltJsonRequest<ReverseSharedAdvanceMovementBody> }
  | { ok: false; message: string } {
  return buildReverseEntryRequest(input);
}

// -----------------------------------------------------------------------------
// 6. Fail-Closed HTTP Envelope Parsers (`{ ok: true, data }`)
// -----------------------------------------------------------------------------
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
  const allowed = new Set<string>([...required, ...optional]);
  for (const key of required) {
    if (!(key in value)) {
      return false;
    }
  }
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      return false;
    }
  }
  return true;
}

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

function uuidStr(value: unknown): string | null {
  return isUuidString(value) ? value.toLowerCase() : null;
}

function nullableUuidStr(value: unknown): string | null | undefined {
  return value === null ? null : (uuidStr(value) ?? undefined);
}

function dateStr(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const check = validateUiCalendarDate(value);
  return check.ok ? check.date : null;
}

function nullableDateStr(value: unknown): string | null | undefined {
  return value === null ? null : (dateStr(value) ?? undefined);
}

function signedMoneyStr(value: unknown): string | null {
  const parsed = parseCanonicalSignedMoneyBigInt(value);
  return parsed === null ? null : parsed.toString();
}

function nonNegativeMoneyStr(value: unknown): string | null {
  const parsed = parseCanonicalNonNegativeMoneyBigInt(value);
  return parsed === null ? null : parsed.toString();
}

function positiveMoneyStr(value: unknown): string | null {
  const parsed = parseCanonicalPositiveMoneyBigInt(value);
  return parsed === null ? null : parsed.toString();
}

function isHttpsPresignedUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 12 || value.length > 4096) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function unwrapOkDataEnvelope(envelope: unknown): unknown | null {
  if (!isRecord(envelope) || !exactKeys(envelope, ["ok", "data"]) || envelope.ok !== true) {
    return null;
  }
  return envelope.data;
}

function partnerKindVal(value: unknown): VendorFinancePartnerKind | null {
  return value === "VENDOR" || value === "COLLABORATOR" ? value : null;
}

function partnerKindFilterVal(value: unknown): VendorFinancePartnerKindFilter | null {
  return value === "ALL" || value === "VENDOR" || value === "COLLABORATOR" ? value : null;
}

function nullableTaxTypeVal(value: unknown): VendorFinanceTaxType | null | undefined {
  if (value === null) return null;
  return value === "VAT" || value === "TNCN" ? value : undefined;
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
  return value === "PAID" ||
    value === "NO_DUE_DATE" ||
    value === "UPCOMING" ||
    value === "DUE_TODAY" ||
    value === "OVERDUE"
    ? value
    : undefined;
}

function periodStatusVal(value: unknown): FinanceAccountingPeriodStatus | null {
  return value === "OPEN" || value === "CLOSED" ? value : null;
}

function parsePartnerSafePeriodProjection(
  value: unknown,
): FinancePartnerSafeAccountingPeriod | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["period_id", "period_code", "label", "start_date", "end_date", "status"])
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
    status === null ||
    endDate < startDate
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

function parseAccountingPeriodProjection(value: unknown): FinanceAccountingPeriod | null {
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
        "version",
        "closed_at",
        "closed_by_display_name",
        "close_reason",
        "reopened_at",
        "reopened_by_display_name",
        "reopen_reason",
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
  const version = posInt(value.version);
  const closedAt = nullableStr(value.closed_at);
  const closedBy = nullableStr(value.closed_by_display_name);
  const closeReason = nullableStr(value.close_reason);
  const reopenedAt = nullableStr(value.reopened_at);
  const reopenedBy = nullableStr(value.reopened_by_display_name);
  const reopenReason = nullableStr(value.reopen_reason);
  const createdAt = nonEmptyStr(value.created_at);
  const updatedAt = nonEmptyStr(value.updated_at);
  if (
    periodId === null ||
    periodCode === null ||
    label === null ||
    startDate === null ||
    endDate === null ||
    status === null ||
    version === null ||
    closedAt === undefined ||
    closedBy === undefined ||
    closeReason === undefined ||
    reopenedAt === undefined ||
    reopenedBy === undefined ||
    reopenReason === undefined ||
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
    version,
    closed_at: closedAt,
    closed_by_display_name: closedBy,
    close_reason: closeReason,
    reopened_at: reopenedAt,
    reopened_by_display_name: reopenedBy,
    reopen_reason: reopenReason,
    created_at: createdAt,
    updated_at: updatedAt,
  };
}

function taxRateBpsVal(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 10_000
    ? value
    : null;
}

function nullableTaxPayeeVal(value: unknown): VendorFinanceTaxPayeeKind | null | undefined {
  if (value === null) return null;
  return value === "PARTNER_VAT" || value === "STATE_PIT" ? value : undefined;
}

function taxSettlementStatusVal(value: unknown): VendorFinanceEntryTaxSettlementStatus | null {
  return value === "NONE" || value === "UNPAID" || value === "PAID" ? value : null;
}

function monthlyTaxStatusFilterVal(value: unknown): VendorFinanceMonthlyTaxStatusFilter | null {
  return value === "all" || value === "unpaid" || value === "settled" || value === "has_tax"
    ? value
    : null;
}

function taxLedgerStatusFilterVal(value: unknown): VendorFinanceTaxLedgerStatusFilter | null {
  return value === "UNPAID" || value === "PAID" || value === "ALL" ? value : null;
}

function parseResolvedPeriodWindowProjection(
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
    ? value.mode === "period" ||
      value.mode === "month" ||
      value.mode === "custom" ||
      value.mode === "all"
      ? value.mode
      : null
    : undefined;
  const periodId = nullableUuidStr(value.period_id);
  const periodCode = nullableStr(value.period_code);
  const label = nullableStr(value.label);
  const startDate = dateStr(value.start_date);
  const endDate = dateStr(value.end_date);
  const status = value.status === null ? null : (periodStatusVal(value.status) ?? undefined);
  const month =
    value.month === null
      ? null
      : typeof value.month === "string" && CALENDAR_MONTH_REGEX.test(value.month)
        ? value.month
        : undefined;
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

export function parseEvidenceSummaryProjection(value: unknown): VendorFinanceEvidenceSummary | null {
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
    sizeBytes > VFIN_UI_EVIDENCE_MAX_BYTES ||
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

function nullableBoolVal(value: unknown): boolean | null | undefined {
  return value === null ? null : (boolVal(value) ?? undefined);
}

function projectIdStr(value: unknown): string | null {
  return isCanonicalUiProjectId(value) ? value : null;
}

function nullableProjectIdStr(value: unknown): string | null | undefined {
  return value === null ? null : (projectIdStr(value) ?? undefined);
}

function ledgerScopeVal(value: unknown): VendorFinanceLedgerScope | null {
  return value === "PROJECT_ACCOUNTANT" || value === "LEGACY_UNALLOCATED" ? value : null;
}

function contractTypeVal(value: unknown): VendorFinanceContractType | null {
  return value === "UNCLASSIFIED" || value === "SEASONAL" || value === "OFFICIAL" ? value : null;
}

function classifiedContractTypeVal(value: unknown): ClassifiedVendorFinanceContractType | null {
  return value === "SEASONAL" || value === "OFFICIAL" ? value : null;
}

export function parseSubLedgerClassificationProjection(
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
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalUiVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const classificationId = uuidStr(value.classification_id);
  const vendorId = isCanonicalUiVendorId(value.vendor_id) ? value.vendor_id : null;
  const projectId = projectIdStr(value.project_id);
  const projectDisplayNameSnapshot = nonEmptyStr(value.project_display_name_snapshot);
  const accountantRef = uuidStr(value.accountant_ref);
  const responsibleName = nonEmptyStr(value.responsible_accountant_display_name);
  const targetContractType = classifiedContractTypeVal(value.target_contract_type);
  const entryCount = posInt(value.classified_entry_count);
  const recCount = nonNegInt(value.classified_reconciliation_count);
  const closingBalanceMinor = signedMoneyStr(value.closing_balance_minor);
  const reason = nonEmptyStr(value.reason);
  const classifiedBy = nonEmptyStr(value.classified_by_display_name);
  const classifiedAt = nonEmptyStr(value.classified_at);

  if (
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    classificationId === null ||
    vendorId === null ||
    projectId === null ||
    projectDisplayNameSnapshot === null ||
    accountantRef === null ||
    responsibleName === null ||
    value.source_contract_type !== "UNCLASSIFIED" ||
    targetContractType === null ||
    entryCount === null ||
    recCount === null ||
    closingBalanceMinor === null ||
    reason === null ||
    classifiedBy === null ||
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
    responsible_accountant_display_name: responsibleName,
    source_contract_type: "UNCLASSIFIED",
    target_contract_type: targetContractType,
    classified_entry_count: entryCount,
    classified_reconciliation_count: recCount,
    closing_balance_minor: closingBalanceMinor,
    reason,
    classified_by_display_name: classifiedBy,
    classified_at: classifiedAt,
  };
}

function visibilityScopeVal(value: unknown): VendorFinanceVisibilityScope | null {
  return value === "ALL" || value === "PROJECT_SCOPED" || value === "NONE" ? value : null;
}

function writeScopeVal(value: unknown): VendorFinanceWriteScope | null {
  return value === "ALL" || value === "ASSIGNED_PROJECTS" || value === "NONE" ? value : null;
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

function parseAccountSummaryProjection(value: unknown): VendorFinanceAccountSummary | null {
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

export function parseVendorFinanceContextEnvelope(
  envelope: unknown,
): VendorFinanceActorContextOptionsResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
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
    !isRecord(data.allowed_actions) ||
    !requiredAndOptionalKeysOnly(
      data.allowed_actions,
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
    !Array.isArray(data.projects) ||
    !Array.isArray(data.vendors) ||
    !Array.isArray(data.accountants)
  ) {
    return null;
  }

  const authorizationDate = dateStr(data.authorization_date);
  const visibilityScope = visibilityScopeVal(data.allowed_actions.visibility_scope);
  const recordScope = writeScopeVal(data.allowed_actions.record_scope);
  const reconcileScope = writeScopeVal(data.allowed_actions.reconcile_scope);
  const canView = boolVal(data.allowed_actions.can_view);
  const canRecord = boolVal(data.allowed_actions.can_record);
  const canReconcile = boolVal(data.allowed_actions.can_reconcile);
  const canManage = boolVal(data.allowed_actions.can_manage_project_assignments);
  const hasCanManagePeriods = "can_manage_periods" in data.allowed_actions;
  const canManagePeriods = hasCanManagePeriods
    ? boolVal(data.allowed_actions.can_manage_periods)
    : undefined;
  const hasCanManageTaxType = "can_manage_partner_tax_type" in data.allowed_actions;
  const canManageTaxType = hasCanManageTaxType
    ? boolVal(data.allowed_actions.can_manage_partner_tax_type)
    : undefined;
  const canViewShared =
    "can_view_shared_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_view_shared_advance)
      : true;
  const canFund =
    "can_fund_vendor_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_fund_vendor_advance)
      : recordScope === "ALL";
  const canRefund =
    "can_record_vendor_refund" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_record_vendor_refund)
      : recordScope === "ALL";
  const canApply =
    "can_apply_vendor_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_apply_vendor_advance)
      : canRecord;
  const hasLegacy = boolVal(data.has_legacy_unallocated);

  if (
    authorizationDate === null ||
    visibilityScope === null ||
    recordScope === null ||
    reconcileScope === null ||
    canView !== true ||
    canRecord === null ||
    canReconcile === null ||
    canManage === null ||
    (hasCanManagePeriods && canManagePeriods === null) ||
    (hasCanManageTaxType && canManageTaxType === null) ||
    canViewShared === null ||
    canFund === null ||
    canRefund === null ||
    canApply === null ||
    hasLegacy === null
  ) {
    return null;
  }

  const projects: VendorFinanceContextProjectOption[] = [];
  for (const rawProject of data.projects) {
    if (
      !isRecord(rawProject) ||
      !exactKeys(rawProject, [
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
    const projectId = projectIdStr(rawProject.project_id);
    const displayName = nonEmptyStr(rawProject.display_name);
    const active = boolVal(rawProject.active);
    const activeAccountantRef = nullableUuidStr(rawProject.active_accountant_ref);
    const activeAccountantName = nullableStr(rawProject.active_accountant_display_name);
    const hasActiveAccountant = boolVal(rawProject.has_active_accountant);
    const canRecordForProject = boolVal(rawProject.can_record_for_project);
    const canReconcileForProject = boolVal(rawProject.can_reconcile_for_project);

    if (
      projectId === null ||
      displayName === null ||
      active === null ||
      activeAccountantRef === undefined ||
      activeAccountantName === undefined ||
      hasActiveAccountant === null ||
      canRecordForProject === null ||
      canReconcileForProject === null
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
      can_record_for_project: canRecordForProject,
      can_reconcile_for_project: canReconcileForProject,
    });
  }

  const vendors: VendorFinanceContextVendorOption[] = [];
  for (const rawVendor of data.vendors) {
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
    const vendorId = isCanonicalUiVendorId(rawVendor.vendor_id) ? rawVendor.vendor_id : null;
    const displayName = nonEmptyStr(rawVendor.display_name);
    const active = boolVal(rawVendor.active);
    const hasTaxType = "tax_type" in rawVendor;
    const taxType = hasTaxType ? nullableTaxTypeVal(rawVendor.tax_type) : undefined;
    const hasRate = "default_tax_rate_bps" in rawVendor;
    const rateBps = hasRate ? taxRateBpsVal(rawVendor.default_tax_rate_bps) : undefined;
    const hasAccountUsername = "account_username" in rawVendor;
    const accountUsername = hasAccountUsername ? nullableStr(rawVendor.account_username) : undefined;
    if (
      vendorId === null ||
      displayName === null ||
      active === null ||
      (hasTaxType && taxType === undefined) ||
      (hasRate && rateBps === null) ||
      (hasAccountUsername && accountUsername === undefined)
    ) {
      return null;
    }
    vendors.push({
      vendor_id: vendorId,
      display_name: displayName,
      active,
      ...(hasTaxType && taxType !== undefined ? { tax_type: taxType } : {}),
      ...(hasRate && rateBps !== null && rateBps !== undefined
        ? { default_tax_rate_bps: rateBps }
        : {}),
      ...(hasAccountUsername && accountUsername !== undefined
        ? { account_username: accountUsername }
        : {}),
    });
  }

  let collaborators: VendorFinanceContextCollaboratorOption[] | undefined;
  if ("collaborators" in data) {
    if (!Array.isArray(data.collaborators)) return null;
    collaborators = [];
    for (const rawCollab of data.collaborators) {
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
      const collabId = isCanonicalUiVendorId(rawCollab.collaborator_id)
        ? rawCollab.collaborator_id
        : null;
      const displayName = nonEmptyStr(rawCollab.display_name);
      const active = boolVal(rawCollab.active);
      const taxType = nullableTaxTypeVal(rawCollab.tax_type);
      const hasRate = "default_tax_rate_bps" in rawCollab;
      const rateBps = hasRate ? taxRateBpsVal(rawCollab.default_tax_rate_bps) : undefined;
      const hasAccountUsername = "account_username" in rawCollab;
      const accountUsername = hasAccountUsername ? nullableStr(rawCollab.account_username) : undefined;
      if (
        collabId === null ||
        displayName === null ||
        active === null ||
        taxType === undefined ||
        (hasRate && rateBps === null) ||
        (hasAccountUsername && accountUsername === undefined)
      ) {
        return null;
      }
      collaborators.push({
        collaborator_id: collabId,
        display_name: displayName,
        active,
        tax_type: taxType,
        ...(hasRate && rateBps !== null && rateBps !== undefined
          ? { default_tax_rate_bps: rateBps }
          : {}),
        ...(hasAccountUsername && accountUsername !== undefined
          ? { account_username: accountUsername }
          : {}),
      });
    }
  }

  let partners: VendorFinanceContextPartnerOption[] | undefined;
  if ("partners" in data) {
    if (!Array.isArray(data.partners)) return null;
    partners = [];
    for (const rawPartner of data.partners) {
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
      const partnerId = isCanonicalUiVendorId(rawPartner.partner_id) ? rawPartner.partner_id : null;
      const displayName = nonEmptyStr(rawPartner.display_name);
      const active = boolVal(rawPartner.active);
      const taxType = nullableTaxTypeVal(rawPartner.tax_type);
      const hasRate = "default_tax_rate_bps" in rawPartner;
      const rateBps = hasRate ? taxRateBpsVal(rawPartner.default_tax_rate_bps) : undefined;
      const hasAccountUsername = "account_username" in rawPartner;
      const accountUsername = hasAccountUsername ? nullableStr(rawPartner.account_username) : undefined;
      if (
        partnerKind === null ||
        partnerId === null ||
        displayName === null ||
        active === null ||
        taxType === undefined ||
        (hasRate && rateBps === null) ||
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
        ...(hasRate && rateBps !== null && rateBps !== undefined
          ? { default_tax_rate_bps: rateBps }
          : {}),
        ...(hasAccountUsername && accountUsername !== undefined
          ? { account_username: accountUsername }
          : {}),
      });
    }
  }

  const accountants: VendorFinanceContextAccountantOption[] = [];
  for (const rawAccountant of data.accountants) {
    if (!isRecord(rawAccountant) || !exactKeys(rawAccountant, ["accountant_ref", "display_name"])) {
      return null;
    }
    const accountantRef = uuidStr(rawAccountant.accountant_ref);
    const displayName = nonEmptyStr(rawAccountant.display_name);
    if (accountantRef === null || displayName === null) {
      return null;
    }
    accountants.push({
      accountant_ref: accountantRef,
      display_name: displayName,
    });
  }

  let periods: FinancePartnerSafeAccountingPeriod[] | undefined;
  if ("periods" in data) {
    if (!Array.isArray(data.periods)) return null;
    periods = [];
    for (const rawPer of data.periods) {
      const p = parsePartnerSafePeriodProjection(rawPer);
      if (!p) return null;
      periods.push(p);
    }
  }

  return {
    authorization_date: authorizationDate,
    allowed_actions: {
      visibility_scope: visibilityScope,
      record_scope: recordScope,
      reconcile_scope: reconcileScope,
      can_view: true,
      can_record: canRecord,
      can_reconcile: canReconcile,
      can_manage_project_assignments: canManage,
      ...(hasCanManagePeriods && canManagePeriods !== null && canManagePeriods !== undefined
        ? { can_manage_periods: canManagePeriods }
        : {}),
      ...(hasCanManageTaxType && canManageTaxType !== null && canManageTaxType !== undefined
        ? { can_manage_partner_tax_type: canManageTaxType }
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

export function parseEntryProjection(value: unknown): VendorFinanceEntryProjection | null {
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
        "tax_payee_kind",
        "tax_rate_bps",
        "tax_amount_minor",
        "tax_signed_delta_minor",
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
  const vendorId = isCanonicalUiVendorId(value.vendor_id) ? value.vendor_id : null;
  const vendorDisplayNameSnapshot = nonEmptyStr(value.vendor_display_name_snapshot);
  const vendorActive = boolVal(value.vendor_active);
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalUiVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const hasPartnerName = "partner_display_name_snapshot" in value;
  const partnerName = hasPartnerName ? nonEmptyStr(value.partner_display_name_snapshot) : undefined;
  const hasPartnerActive = "partner_active" in value;
  const partnerActive = hasPartnerActive ? boolVal(value.partner_active) : undefined;
  const hasTaxType = "tax_type" in value;
  const taxType = hasTaxType ? nullableTaxTypeVal(value.tax_type) : undefined;
  const hasTaxPayee = "tax_payee_kind" in value;
  const taxPayee = hasTaxPayee ? nullableTaxPayeeVal(value.tax_payee_kind) : undefined;
  const hasTaxRateBps = "tax_rate_bps" in value;
  const taxRateBps = hasTaxRateBps ? taxRateBpsVal(value.tax_rate_bps) : undefined;
  const hasTaxAmt = "tax_amount_minor" in value;
  const taxAmt = hasTaxAmt ? nonNegativeMoneyStr(value.tax_amount_minor) : undefined;
  const hasTaxDelta = "tax_signed_delta_minor" in value;
  const taxDelta = hasTaxDelta ? signedMoneyStr(value.tax_signed_delta_minor) : undefined;
  const hasTaxSettleStatus = "tax_settlement_status" in value;
  const taxSettleStatus = hasTaxSettleStatus
    ? taxSettlementStatusVal(value.tax_settlement_status)
    : undefined;
  const hasTaxPaidDate = "tax_paid_date" in value;
  const taxPaidDate = hasTaxPaidDate ? nullableDateStr(value.tax_paid_date) : undefined;
  const hasTaxSettleId = "tax_settlement_id" in value;
  const taxSettleId = hasTaxSettleId ? nullableUuidStr(value.tax_settlement_id) : undefined;
  const hasTaxSettleDoc = "tax_settlement_document_no" in value;
  const taxSettleDoc = hasTaxSettleDoc
    ? value.tax_settlement_document_no === null
      ? null
      : typeof value.tax_settlement_document_no === "string" &&
          TAX_SETTLEMENT_DOC_NO_REGEX.test(value.tax_settlement_document_no)
        ? value.tax_settlement_document_no
        : undefined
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
  const projectId = nullableProjectIdStr(value.project_id);
  const projectDisplayNameSnapshot = nullableStr(value.project_display_name_snapshot);
  const accountantRef = nullableUuidStr(value.accountant_ref);
  const responsibleAccountantDisplayName = nullableStr(value.responsible_accountant_display_name);
  const contractType = contractTypeVal(value.contract_type);
  const vendorSequence = posInt(value.vendor_sequence);
  const cursorSequence = posInt(value.cursor_sequence);
  const documentNo =
    typeof value.document_no === "string" && DOCUMENT_NO_REGEX.test(value.document_no)
      ? value.document_no
      : null;
  const documentKind =
    typeof value.document_kind === "string" &&
    (VFIN_UI_DOCUMENT_KINDS as readonly string[]).includes(value.document_kind)
      ? (value.document_kind as VendorFinanceDocumentKind)
      : null;
  const documentTitleVi = nonEmptyStr(value.document_title_vi);
  const entryType =
    typeof value.entry_type === "string" &&
    (VFIN_UI_ENTRY_TYPES as readonly string[]).includes(value.entry_type)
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
  const evidence = value.evidence === null ? null : parseEvidenceSummaryProjection(value.evidence);
  const createdByDisplayName = nonEmptyStr(value.created_by_display_name);
  const createdAt = nonEmptyStr(value.created_at);
  const disclaimer =
    value.internal_disclaimer === VFIN_UI_INTERNAL_DISCLAIMER_VI
      ? VFIN_UI_INTERNAL_DISCLAIMER_VI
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
    (hasTaxPayee && taxPayee === undefined) ||
    (hasTaxRateBps && taxRateBps === null) ||
    (hasTaxAmt && taxAmt === null) ||
    (hasTaxDelta && taxDelta === null) ||
    (hasTaxSettleStatus && taxSettleStatus === null) ||
    (hasTaxPaidDate && taxPaidDate === undefined) ||
    (hasTaxSettleId && taxSettleId === undefined) ||
    (hasTaxSettleDoc && taxSettleDoc === undefined) ||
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
    responsibleAccountantDisplayName === undefined ||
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
      responsibleAccountantDisplayName === null)
  ) {
    return null;
  }
  if (
    ledgerScope === "LEGACY_UNALLOCATED" &&
    (projectId !== null || accountantRef !== null || contractType !== "UNCLASSIFIED")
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
    vendor_id: vendorId,
    vendor_display_name_snapshot: vendorDisplayNameSnapshot,
    ...(hasPartnerName && partnerName ? { partner_display_name_snapshot: partnerName } : {}),
    vendor_active: vendorActive,
    ...(hasPartnerActive && partnerActive !== null && partnerActive !== undefined
      ? { partner_active: partnerActive }
      : {}),
    ...(hasTaxType && taxType !== undefined ? { tax_type: taxType } : {}),
    ...(hasTaxPayee && taxPayee !== undefined ? { tax_payee_kind: taxPayee } : {}),
    ...(hasTaxRateBps && taxRateBps !== null && taxRateBps !== undefined
      ? { tax_rate_bps: taxRateBps }
      : {}),
    ...(hasTaxAmt && taxAmt !== null && taxAmt !== undefined ? { tax_amount_minor: taxAmt } : {}),
    ...(hasTaxDelta && taxDelta !== null && taxDelta !== undefined
      ? { tax_signed_delta_minor: taxDelta }
      : {}),
    ...(hasTaxSettleStatus && taxSettleStatus !== null && taxSettleStatus !== undefined
      ? { tax_settlement_status: taxSettleStatus }
      : {}),
    ...(hasTaxPaidDate && taxPaidDate !== undefined ? { tax_paid_date: taxPaidDate } : {}),
    ...(hasTaxSettleId && taxSettleId !== undefined ? { tax_settlement_id: taxSettleId } : {}),
    ...(hasTaxSettleDoc && taxSettleDoc !== undefined
      ? { tax_settlement_document_no: taxSettleDoc }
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
    ledger_scope: ledgerScope,
    project_id: projectId,
    project_display_name_snapshot: projectDisplayNameSnapshot,
    accountant_ref: accountantRef,
    responsible_accountant_display_name: responsibleAccountantDisplayName,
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
    ...(hasDueDate && dueDate !== undefined ? { due_date: dueDate } : {}),
    ...(hasRefDocNo && refDocNo !== undefined ? { reference_document_no: refDocNo } : {}),
    ...(hasRemaining && remainingPayable !== undefined
      ? { remaining_payable_minor: remainingPayable }
      : {}),
    ...(hasDueStatus && dueStatus !== undefined ? { due_status: dueStatus } : {}),
    ...(hasOverdueDays && overdueDays !== undefined ? { overdue_days: overdueDays } : {}),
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

export function parseReconciliationProjection(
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
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalUiVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const reconciliationId = uuidStr(value.reconciliation_id);
  const vendorId = isCanonicalUiVendorId(value.vendor_id) ? value.vendor_id : null;
  const ledgerScope = ledgerScopeVal(value.ledger_scope);
  const projectId = nullableProjectIdStr(value.project_id);
  const projectDisplayNameSnapshot = nullableStr(value.project_display_name_snapshot);
  const accountantRef = nullableUuidStr(value.accountant_ref);
  const responsibleAccountantDisplayName = nullableStr(value.responsible_accountant_display_name);
  const contractType = contractTypeVal(value.contract_type);
  const asOfDate = dateStr(value.as_of_date);
  const systemBalanceMinor = signedMoneyStr(value.system_balance_minor);
  const confirmedBalanceMinor = signedMoneyStr(value.confirmed_balance_minor);
  const differenceMinor = signedMoneyStr(value.difference_minor);
  const ledgerSeq = nonNegInt(value.ledger_sequence_at_reconciliation);
  const reason = nonEmptyStr(value.reason);
  const canAttachEvidence = boolVal(value.can_attach_evidence);
  const evidence = value.evidence === null ? null : parseEvidenceSummaryProjection(value.evidence);
  const createdByDisplayName = nonEmptyStr(value.created_by_display_name);
  const createdAt = nonEmptyStr(value.created_at);

  if (
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    reconciliationId === null ||
    vendorId === null ||
    ledgerScope === null ||
    projectId === undefined ||
    projectDisplayNameSnapshot === undefined ||
    accountantRef === undefined ||
    responsibleAccountantDisplayName === undefined ||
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
      responsibleAccountantDisplayName === null)
  ) {
    return null;
  }
  if (
    ledgerScope === "LEGACY_UNALLOCATED" &&
    (projectId !== null || accountantRef !== null || contractType !== "UNCLASSIFIED")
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
    responsible_accountant_display_name: responsibleAccountantDisplayName,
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

const UI_SUBLEDGER_PERIOD_METRIC_KEYS = [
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

const UI_ROLLUP_PERIOD_METRIC_KEYS = [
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

const UI_LIST_FILTER_PERIOD_KEYS = [
  "period_mode",
  "period_id",
  "month",
  "from_date",
  "to_date",
] as const;

const UI_LIST_PERIOD_MODES = ["all", "current", "period", "month", "custom"] as const;

function parseUiListPeriodWindow(value: unknown): VendorFinanceListPeriodWindow | null {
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
  const month =
    value.month === null
      ? null
      : typeof value.month === "string" && CALENDAR_MONTH_REGEX.test(value.month)
        ? value.month
        : undefined;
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

function parseUiOptionalListFilterPeriodFields(rawFilters: Record<string, unknown>): {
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
      !(UI_LIST_PERIOD_MODES as readonly string[]).includes(rawFilters.period_mode)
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
    } else if (
      typeof rawFilters.month === "string" &&
      CALENDAR_MONTH_REGEX.test(rawFilters.month)
    ) {
      out.month = rawFilters.month;
    } else {
      return null;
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

function parseUiOptionalSubLedgerPeriodMetrics(raw: Record<string, unknown>): {
  opening_balance_minor?: string;
  period_payable_minor?: string;
  period_paid_minor?: string;
  period_payment_minor?: string;
  period_advance_offset_minor?: string;
  period_tax_minor?: string;
  period_vat_tax_minor?: string;
  period_tncn_tax_minor?: string;
  period_tax_paid_minor?: string;
  unpaid_tax_minor?: string;
  unpaid_vat_tax_minor?: string;
  unpaid_tncn_tax_minor?: string;
  unpaid_tax_entry_count?: number;
  period_entry_count?: number;
} | null {
  const out: {
    opening_balance_minor?: string;
    period_payable_minor?: string;
    period_paid_minor?: string;
    period_payment_minor?: string;
    period_advance_offset_minor?: string;
    period_tax_minor?: string;
    period_vat_tax_minor?: string;
    period_tncn_tax_minor?: string;
    period_tax_paid_minor?: string;
    unpaid_tax_minor?: string;
    unpaid_vat_tax_minor?: string;
    unpaid_tncn_tax_minor?: string;
    unpaid_tax_entry_count?: number;
    period_entry_count?: number;
  } = {};
  for (const key of [
    "opening_balance_minor",
    "period_payable_minor",
    "period_paid_minor",
    "period_payment_minor",
    "period_advance_offset_minor",
    "period_tax_minor",
    "period_vat_tax_minor",
    "period_tncn_tax_minor",
    "period_tax_paid_minor",
    "unpaid_tax_minor",
    "unpaid_vat_tax_minor",
    "unpaid_tncn_tax_minor",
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
  if ("period_entry_count" in raw) {
    const cnt = nonNegInt(raw.period_entry_count);
    if (cnt === null) return null;
    out.period_entry_count = cnt;
  }
  return out;
}

function parseUiOptionalRollupPeriodMetrics(raw: Record<string, unknown>): {
  opening_balance_total_minor?: string;
  period_payable_total_minor?: string;
  period_paid_total_minor?: string;
  period_tax_total_minor?: string;
  period_vat_tax_total_minor?: string;
  period_tncn_tax_total_minor?: string;
  period_tax_paid_total_minor?: string;
  unpaid_tax_minor?: string;
  unpaid_vat_tax_minor?: string;
  unpaid_tncn_tax_minor?: string;
  unpaid_tax_entry_count?: number;
  period_entry_count?: number;
} | null {
  const out: {
    opening_balance_total_minor?: string;
    period_payable_total_minor?: string;
    period_paid_total_minor?: string;
    period_tax_total_minor?: string;
    period_vat_tax_total_minor?: string;
    period_tncn_tax_total_minor?: string;
    period_tax_paid_total_minor?: string;
    unpaid_tax_minor?: string;
    unpaid_vat_tax_minor?: string;
    unpaid_tncn_tax_minor?: string;
    unpaid_tax_entry_count?: number;
    period_entry_count?: number;
  } = {};
  for (const key of [
    "opening_balance_total_minor",
    "period_payable_total_minor",
    "period_paid_total_minor",
    "period_tax_total_minor",
    "period_vat_tax_total_minor",
    "period_tncn_tax_total_minor",
    "period_tax_paid_total_minor",
    "unpaid_tax_minor",
    "unpaid_vat_tax_minor",
    "unpaid_tncn_tax_minor",
  ] as const) {
    if (key in raw) {
      const parsed = signedMoneyStr(raw[key]);
      if (parsed === null) return null;
      out[key] = parsed;
    }
  }
  for (const cntKey of ["period_entry_count", "unpaid_tax_entry_count"] as const) {
    if (cntKey in raw) {
      const cnt = nonNegInt(raw[cntKey]);
      if (cnt === null) return null;
      out[cntKey] = cnt;
    }
  }
  return out;
}

function parseListSubLedgerItem(value: unknown): VendorFinanceListSubLedgerItem | null {
  if (
    !isRecord(value) ||
    !requiredAndOptionalKeysOnly(
      value,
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
        ...UI_SUBLEDGER_PERIOD_METRIC_KEYS,
      ],
    )
  ) {
    return null;
  }
  const periodMetrics = parseUiOptionalSubLedgerPeriodMetrics(value);
  if (periodMetrics === null) return null;
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalUiVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const ledgerScope = ledgerScopeVal(value.ledger_scope);
  const projectId = nullableProjectIdStr(value.project_id);
  const projectDisplayName = nullableStr(value.project_display_name);
  const accountantRef = nullableUuidStr(value.accountant_ref);
  const responsibleName = nullableStr(value.responsible_accountant_display_name);
  const contractType = contractTypeVal(value.contract_type);
  const currentBalance = signedMoneyStr(value.current_balance_minor);
  const direction = balanceDirectionVal(value.balance_direction);
  const hasOverduePay = "overdue_payable_minor" in value;
  const overduePay = hasOverduePay ? nonNegativeMoneyStr(value.overdue_payable_minor) : undefined;
  const hasOverdueCount = "overdue_entry_count" in value;
  const overdueCount = hasOverdueCount ? nonNegInt(value.overdue_entry_count) : undefined;
  const hasSlUnpaidTax = "unpaid_tax_minor" in value;
  const slUnpaidTax = hasSlUnpaidTax ? signedMoneyStr(value.unpaid_tax_minor) : undefined;
  const hasSlUnpaidVat = "unpaid_vat_tax_minor" in value;
  const slUnpaidVat = hasSlUnpaidVat ? signedMoneyStr(value.unpaid_vat_tax_minor) : undefined;
  const hasSlUnpaidTncn = "unpaid_tncn_tax_minor" in value;
  const slUnpaidTncn = hasSlUnpaidTncn ? signedMoneyStr(value.unpaid_tncn_tax_minor) : undefined;
  const hasSlUnpaidTaxCnt = "unpaid_tax_entry_count" in value;
  const slUnpaidTaxCnt = hasSlUnpaidTaxCnt ? nonNegInt(value.unpaid_tax_entry_count) : undefined;
  const entryCount = nonNegInt(value.entry_count);
  const hasOpening = boolVal(value.has_opening_entry);
  const eligible = boolVal(value.eligible_for_opening);
  const lastReconciled = nullableDateStr(value.last_reconciled_as_of_date);

  if (
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    ledgerScope === null ||
    projectId === undefined ||
    projectDisplayName === undefined ||
    accountantRef === undefined ||
    responsibleName === undefined ||
    contractType === null ||
    currentBalance === null ||
    direction === null ||
    (hasOverduePay && overduePay === null) ||
    (hasOverdueCount && overdueCount === null) ||
    (hasSlUnpaidTax && slUnpaidTax === null) ||
    (hasSlUnpaidVat && slUnpaidVat === null) ||
    (hasSlUnpaidTncn && slUnpaidTncn === null) ||
    (hasSlUnpaidTaxCnt && slUnpaidTaxCnt === null) ||
    entryCount === null ||
    hasOpening === null ||
    eligible === null ||
    lastReconciled === undefined
  ) {
    return null;
  }

  return {
    ...(hasPartnerKind && partnerKind ? { partner_kind: partnerKind } : {}),
    ...(hasPartnerId && partnerId ? { partner_id: partnerId } : {}),
    ledger_scope: ledgerScope,
    project_id: projectId,
    project_display_name: projectDisplayName,
    accountant_ref: accountantRef,
    responsible_accountant_display_name: responsibleName,
    contract_type: contractType,
    ...periodMetrics,
    current_balance_minor: currentBalance,
    balance_direction: direction,
    ...(hasOverduePay && overduePay !== null && overduePay !== undefined
      ? { overdue_payable_minor: overduePay }
      : {}),
    ...(hasOverdueCount && overdueCount !== null && overdueCount !== undefined
      ? { overdue_entry_count: overdueCount }
      : {}),
    entry_count: entryCount,
    has_opening_entry: hasOpening,
    eligible_for_opening: eligible,
    last_reconciled_as_of_date: lastReconciled,
  };
}

export function parseVendorListEnvelope(envelope: unknown): VendorFinanceVendorListResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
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
    ) ||
    !isRecord(data.allowed_actions) ||
    !requiredAndOptionalKeysOnly(
      data.allowed_actions,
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
    !isRecord(data.summary) ||
    !requiredAndOptionalKeysOnly(
      data.summary,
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
        "total_period_paid_minor",
        "total_period_tax_minor",
        "total_period_vat_tax_minor",
        "total_period_tncn_tax_minor",
        "total_period_tax_paid_minor",
        "total_unpaid_tax_minor",
        "total_unpaid_vat_tax_minor",
        "total_unpaid_tncn_tax_minor",
        "unpaid_tax_entry_count",
        "partners_with_unpaid_tax_count",
        "total_shared_advance_minor",
        "total_overdue_payable_minor",
        "overdue_entry_count",
        "partners_with_overdue_count",
        "total_partner_count",
        "vendor_count",
        "collaborator_count",
      ],
    ) ||
    !isRecord(data.filters) ||
    !requiredAndOptionalKeysOnly(
      data.filters,
      [
        "search",
        "active",
        "balance_filter",
        "project_id",
        "accountant_ref",
        "ledger_scope",
        "contract_type",
      ],
      ["partner_kind", "tax_type", "group_by", "overdue_only", ...UI_LIST_FILTER_PERIOD_KEYS],
    ) ||
    !Array.isArray(data.vendors)
  ) {
    return null;
  }

  const authorizationDate = dateStr(data.authorization_date);
  let periodWindow: VendorFinanceListPeriodWindow | undefined;
  if ("period_window" in data && data.period_window !== undefined) {
    const parsedWindow = parseUiListPeriodWindow(data.period_window);
    if (!parsedWindow) return null;
    periodWindow = parsedWindow;
  }
  const visibilityScope = visibilityScopeVal(data.allowed_actions.visibility_scope);
  const canView = boolVal(data.allowed_actions.can_view);
  const canRecord = boolVal(data.allowed_actions.can_record);
  const canReconcile = boolVal(data.allowed_actions.can_reconcile);
  const canManage = boolVal(data.allowed_actions.can_manage_project_assignments);
  const hasCanManagePeriods = "can_manage_periods" in data.allowed_actions;
  const canManagePeriods = hasCanManagePeriods
    ? boolVal(data.allowed_actions.can_manage_periods)
    : undefined;
  const hasCanManageTaxType = "can_manage_partner_tax_type" in data.allowed_actions;
  const canManageTaxType = hasCanManageTaxType
    ? boolVal(data.allowed_actions.can_manage_partner_tax_type)
    : undefined;
  const canViewShared =
    "can_view_shared_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_view_shared_advance)
      : true;
  const canFund =
    "can_fund_vendor_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_fund_vendor_advance)
      : visibilityScope === "ALL" && Boolean(canRecord);
  const canRefund =
    "can_record_vendor_refund" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_record_vendor_refund)
      : visibilityScope === "ALL" && Boolean(canRecord);
  const canApply =
    "can_apply_vendor_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_apply_vendor_advance)
      : canRecord;
  const activeAssignedCount = nonNegInt(data.allowed_actions.active_assigned_project_count);

  const hasTotalOpening = "total_opening_balance_minor" in data.summary;
  const totalOpening = hasTotalOpening
    ? signedMoneyStr(data.summary.total_opening_balance_minor)
    : undefined;
  const hasTotalPeriodPayable = "total_period_payable_minor" in data.summary;
  const totalPeriodPayable = hasTotalPeriodPayable
    ? signedMoneyStr(data.summary.total_period_payable_minor)
    : undefined;
  const hasTotalPeriodPaid = "total_period_paid_minor" in data.summary;
  const totalPeriodPaid = hasTotalPeriodPaid
    ? signedMoneyStr(data.summary.total_period_paid_minor)
    : undefined;
  const hasSumTaxInc = "total_period_tax_minor" in data.summary;
  const sumTaxInc = hasSumTaxInc
    ? signedMoneyStr(data.summary.total_period_tax_minor)
    : undefined;
  const hasSumVatInc = "total_period_vat_tax_minor" in data.summary;
  const sumVatInc = hasSumVatInc
    ? signedMoneyStr(data.summary.total_period_vat_tax_minor)
    : undefined;
  const hasSumTncnInc = "total_period_tncn_tax_minor" in data.summary;
  const sumTncnInc = hasSumTncnInc
    ? signedMoneyStr(data.summary.total_period_tncn_tax_minor)
    : undefined;
  const hasSumTaxPaid = "total_period_tax_paid_minor" in data.summary;
  const sumTaxPaid = hasSumTaxPaid
    ? signedMoneyStr(data.summary.total_period_tax_paid_minor)
    : undefined;
  const hasSumUnpaidTax = "total_unpaid_tax_minor" in data.summary;
  const sumUnpaidTax = hasSumUnpaidTax
    ? signedMoneyStr(data.summary.total_unpaid_tax_minor)
    : undefined;
  const hasSumUnpaidVat = "total_unpaid_vat_tax_minor" in data.summary;
  const sumUnpaidVat = hasSumUnpaidVat
    ? signedMoneyStr(data.summary.total_unpaid_vat_tax_minor)
    : undefined;
  const hasSumUnpaidTncn = "total_unpaid_tncn_tax_minor" in data.summary;
  const sumUnpaidTncn = hasSumUnpaidTncn
    ? signedMoneyStr(data.summary.total_unpaid_tncn_tax_minor)
    : undefined;
  const hasSumUnpaidTaxCount = "unpaid_tax_entry_count" in data.summary;
  const sumUnpaidTaxCount = hasSumUnpaidTaxCount
    ? nonNegInt(data.summary.unpaid_tax_entry_count)
    : undefined;
  const hasPartnersUnpaidTax = "partners_with_unpaid_tax_count" in data.summary;
  const partnersUnpaidTax = hasPartnersUnpaidTax
    ? nonNegInt(data.summary.partners_with_unpaid_tax_count)
    : undefined;
  const totalPayable = nonNegativeMoneyStr(data.summary.total_payable_minor);
  const totalAdvance = nonNegativeMoneyStr(data.summary.total_advance_minor);
  const totalSharedAdvance =
    "total_shared_advance_minor" in data.summary
      ? nonNegativeMoneyStr(data.summary.total_shared_advance_minor)
      : "0";
  const netBalance = signedMoneyStr(data.summary.net_balance_minor);
  const hasSumOverduePay = "total_overdue_payable_minor" in data.summary;
  const sumOverduePay = hasSumOverduePay
    ? nonNegativeMoneyStr(data.summary.total_overdue_payable_minor)
    : undefined;
  const hasSumOverdueCount = "overdue_entry_count" in data.summary;
  const sumOverdueCount = hasSumOverdueCount
    ? nonNegInt(data.summary.overdue_entry_count)
    : undefined;
  const hasPartnersOverdue = "partners_with_overdue_count" in data.summary;
  const partnersOverdue = hasPartnersOverdue
    ? nonNegInt(data.summary.partners_with_overdue_count)
    : undefined;
  const payableCount = nonNegInt(data.summary.vendors_with_payable_count);
  const advanceCount = nonNegInt(data.summary.vendors_with_advance_count);
  const nonzeroCount = nonNegInt(data.summary.vendors_with_nonzero_balance_count);
  const totalVendorCount = nonNegInt(data.summary.total_vendor_count);
  const hasTotalPartnerCount = "total_partner_count" in data.summary;
  const totalPartnerCount = hasTotalPartnerCount
    ? nonNegInt(data.summary.total_partner_count)
    : undefined;
  const hasVendorCount = "vendor_count" in data.summary;
  const vendorCount = hasVendorCount ? nonNegInt(data.summary.vendor_count) : undefined;
  const hasCollabCount = "collaborator_count" in data.summary;
  const collabCount = hasCollabCount ? nonNegInt(data.summary.collaborator_count) : undefined;
  const uninitializedCount = nonNegInt(data.summary.uninitialized_vendor_count);
  const subLedgerCount = nonNegInt(data.summary.sub_ledger_count);

  let nonProjectSummary: VendorFinanceNonProjectSummary | undefined;
  if ("non_project_summary" in data) {
    const npr = data.non_project_summary;
    if (
      !isRecord(npr) ||
      !requiredAndOptionalKeysOnly(
        npr,
        [
          "shared_advance_total_minor",
          "shared_advance_partner_count",
          "legacy_payable_minor",
          "legacy_advance_minor",
          "legacy_overdue_payable_minor",
          "legacy_entry_count",
        ],
        [],
      )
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

  const search = nullableStr(data.filters.search);
  const active = data.filters.active;
  const balanceFilter =
    typeof data.filters.balance_filter === "string" &&
    (VFIN_UI_BALANCE_FILTERS as readonly string[]).includes(data.filters.balance_filter)
      ? (data.filters.balance_filter as VendorFinanceBalanceFilter)
      : null;
  const filterProjectId = nullableProjectIdStr(data.filters.project_id);
  const filterAccountantRef = nullableUuidStr(data.filters.accountant_ref);
  const filterLedgerScope = data.filters.ledger_scope;
  const filterContractType = data.filters.contract_type;
  const hasFilterKind = "partner_kind" in data.filters;
  const filterKind = hasFilterKind ? partnerKindFilterVal(data.filters.partner_kind) : undefined;
  const hasFilterTax = "tax_type" in data.filters;
  const filterTax = hasFilterTax ? taxTypeFilterVal(data.filters.tax_type) : undefined;
  const hasFilterGroup = "group_by" in data.filters;
  const filterGroup = hasFilterGroup ? groupByVal(data.filters.group_by) : undefined;
  const hasFilterOverdue = "overdue_only" in data.filters;
  const filterOverdue = hasFilterOverdue ? boolVal(data.filters.overdue_only) : undefined;
  const filterPeriodFields = parseUiOptionalListFilterPeriodFields(data.filters);
  const page = posInt(data.page);
  const pageSize = posInt(data.page_size);
  const total = nonNegInt(data.total);
  const hasMore = boolVal(data.has_more);

  if (
    authorizationDate === null ||
    visibilityScope === null ||
    canView !== true ||
    canRecord === null ||
    canReconcile === null ||
    canManage === null ||
    (hasCanManagePeriods && canManagePeriods === null) ||
    (hasCanManageTaxType && canManageTaxType === null) ||
    canViewShared === null ||
    canFund === null ||
    canRefund === null ||
    canApply === null ||
    activeAssignedCount === null ||
    (hasTotalOpening && totalOpening === null) ||
    (hasTotalPeriodPayable && totalPeriodPayable === null) ||
    (hasTotalPeriodPaid && totalPeriodPaid === null) ||
    (hasSumTaxInc && sumTaxInc === null) ||
    (hasSumVatInc && sumVatInc === null) ||
    (hasSumTncnInc && sumTncnInc === null) ||
    (hasSumTaxPaid && sumTaxPaid === null) ||
    (hasSumUnpaidTax && sumUnpaidTax === null) ||
    (hasSumUnpaidVat && sumUnpaidVat === null) ||
    (hasSumUnpaidTncn && sumUnpaidTncn === null) ||
    (hasSumUnpaidTaxCount && sumUnpaidTaxCount === null) ||
    (hasPartnersUnpaidTax && partnersUnpaidTax === null) ||
    filterPeriodFields === null ||
    totalPayable === null ||
    totalAdvance === null ||
    totalSharedAdvance === null ||
    netBalance === null ||
    (hasSumOverduePay && sumOverduePay === null) ||
    (hasSumOverdueCount && sumOverdueCount === null) ||
    (hasPartnersOverdue && partnersOverdue === null) ||
    payableCount === null ||
    advanceCount === null ||
    nonzeroCount === null ||
    totalVendorCount === null ||
    (hasTotalPartnerCount && totalPartnerCount === null) ||
    (hasVendorCount && vendorCount === null) ||
    (hasCollabCount && collabCount === null) ||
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
    (filterContractType !== "all" &&
      filterContractType !== "SEASONAL" &&
      filterContractType !== "OFFICIAL" &&
      filterContractType !== "UNCLASSIFIED") ||
    (hasFilterKind && filterKind === null) ||
    (hasFilterTax && filterTax === null) ||
    (hasFilterGroup && filterGroup === null) ||
    (hasFilterOverdue && filterOverdue === null) ||
    page === null ||
    pageSize === null ||
    total === null ||
    hasMore === null
  ) {
    return null;
  }

  const vendors: VendorFinanceListItem[] = [];
  for (const item of data.vendors) {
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
          ...UI_ROLLUP_PERIOD_METRIC_KEYS,
        ],
      ) ||
      !Array.isArray(item.sub_ledgers)
    ) {
      return null;
    }
    const itemPeriodMetrics = parseUiOptionalRollupPeriodMetrics(item);
    if (itemPeriodMetrics === null) return null;
    const hasItemKind = "partner_kind" in item;
    const itemKind = hasItemKind ? partnerKindVal(item.partner_kind) : undefined;
    const hasItemPid = "partner_id" in item;
    const itemPid = hasItemPid
      ? isCanonicalUiVendorId(item.partner_id)
        ? item.partner_id
        : null
      : undefined;
    const vendorId = isCanonicalUiVendorId(item.vendor_id) ? item.vendor_id : null;
    const displayName = nonEmptyStr(item.display_name);
    const itemActive = boolVal(item.active);
    const hasItemTax = "tax_type" in item;
    const itemTax = hasItemTax ? nullableTaxTypeVal(item.tax_type) : undefined;
    const hasItemRate = "default_tax_rate_bps" in item;
    const itemRate = hasItemRate ? taxRateBpsVal(item.default_tax_rate_bps) : undefined;
    const itemSubLedgerCount = nonNegInt(item.sub_ledger_count);
    const payableTotal = nonNegativeMoneyStr(item.payable_total_minor);
    const advanceTotal = nonNegativeMoneyStr(item.advance_total_minor);
    const sharedAdvanceBalance =
      "shared_advance_balance_minor" in item
        ? nonNegativeMoneyStr(item.shared_advance_balance_minor)
        : "0";
    const hasItemOverduePay = "overdue_payable_minor" in item;
    const itemOverduePay = hasItemOverduePay
      ? nonNegativeMoneyStr(item.overdue_payable_minor)
      : undefined;
    const hasItemOverdueCount = "overdue_entry_count" in item;
    const itemOverdueCount = hasItemOverdueCount
      ? nonNegInt(item.overdue_entry_count)
      : undefined;
    const currentBalance = signedMoneyStr(item.current_balance_minor);
    const direction = listBalanceDirectionVal(item.balance_direction);
    const entryCount = nonNegInt(item.entry_count);
    const hasOpening = boolVal(item.has_opening_entry);
    const eligible = boolVal(item.eligible_for_opening);
    const lastEffectiveDate = nullableDateStr(item.last_effective_date);
    const lastEntryAt = nullableStr(item.last_entry_at);
    const lastReconciled = nullableDateStr(item.last_reconciled_as_of_date);

    if (
      (hasItemKind && itemKind === null) ||
      (hasItemPid && itemPid === null) ||
      vendorId === null ||
      displayName === null ||
      itemActive === null ||
      (hasItemTax && itemTax === undefined) ||
      (hasItemRate && itemRate === null) ||
      itemSubLedgerCount === null ||
      payableTotal === null ||
      advanceTotal === null ||
      sharedAdvanceBalance === null ||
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
    for (const rawSub of item.sub_ledgers) {
      const parsedSub = parseListSubLedgerItem(rawSub);
      if (!parsedSub) return null;
      subLedgers.push(parsedSub);
    }

    vendors.push({
      ...(hasItemKind && itemKind ? { partner_kind: itemKind } : {}),
      ...(hasItemPid && itemPid ? { partner_id: itemPid } : {}),
      vendor_id: vendorId,
      display_name: displayName,
      active: itemActive,
      ...(hasItemTax && itemTax !== undefined ? { tax_type: itemTax } : {}),
      ...(hasItemRate && itemRate !== null && itemRate !== undefined
        ? { default_tax_rate_bps: itemRate }
        : {}),
      sub_ledger_count: itemSubLedgerCount,
      ...itemPeriodMetrics,
      payable_total_minor: payableTotal,
      advance_total_minor: advanceTotal,
      shared_advance_balance_minor: sharedAdvanceBalance,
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
  if ("projects" in data) {
    if (!Array.isArray(data.projects)) return null;
    projects = [];
    for (const rawProj of data.projects) {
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
          UI_ROLLUP_PERIOD_METRIC_KEYS,
        ) ||
        !Array.isArray(rawProj.sub_ledgers)
      ) {
        return null;
      }
      const projPeriodMetrics = parseUiOptionalRollupPeriodMetrics(rawProj);
      if (projPeriodMetrics === null) return null;
      const pId = projectIdStr(rawProj.project_id);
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
        pLastEff === undefined
      ) {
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
            ["default_tax_rate_bps", ...UI_SUBLEDGER_PERIOD_METRIC_KEYS],
          )
        ) {
          return null;
        }
        const slPeriodMetrics = parseUiOptionalSubLedgerPeriodMetrics(rawSl);
        if (slPeriodMetrics === null) return null;
        const slKind = partnerKindVal(rawSl.partner_kind);
        const slPid = isCanonicalUiVendorId(rawSl.partner_id) ? rawSl.partner_id : null;
        const slPname = nonEmptyStr(rawSl.partner_display_name);
        const slPactive = boolVal(rawSl.partner_active);
        const slTax = nullableTaxTypeVal(rawSl.tax_type);
        const hasSlRate = "default_tax_rate_bps" in rawSl;
        const slRate = hasSlRate ? taxRateBpsVal(rawSl.default_tax_rate_bps) : undefined;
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
          (hasSlRate && slRate === null) ||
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
          ...(hasSlRate && slRate !== null && slRate !== undefined
            ? { default_tax_rate_bps: slRate }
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
        project_id: pId,
        project_display_name: pName,
        project_active: pActive,
        partner_count: pPartnerCount,
        sub_ledger_count: pSlCount,
        ...projPeriodMetrics,
        payable_total_minor: pPayable,
        advance_total_minor: pAdvance,
        overdue_payable_minor: pOverduePay,
        overdue_entry_count: pOverdueCount,
        entry_count: pEntries,
        last_effective_date: pLastEff,
        sub_ledgers: projSls,
      });
    }
  }

  const summary: VendorFinanceCompanySummary = {
    ...(hasTotalOpening && totalOpening !== null && totalOpening !== undefined
      ? { total_opening_balance_minor: totalOpening }
      : {}),
    ...(hasTotalPeriodPayable && totalPeriodPayable !== null && totalPeriodPayable !== undefined
      ? { total_period_payable_minor: totalPeriodPayable }
      : {}),
    ...(hasTotalPeriodPaid && totalPeriodPaid !== null && totalPeriodPaid !== undefined
      ? { total_period_paid_minor: totalPeriodPaid }
      : {}),
    ...(hasSumTaxInc && sumTaxInc !== null && sumTaxInc !== undefined
      ? { total_period_tax_minor: sumTaxInc }
      : {}),
    ...(hasSumVatInc && sumVatInc !== null && sumVatInc !== undefined
      ? { total_period_vat_tax_minor: sumVatInc }
      : {}),
    ...(hasSumTncnInc && sumTncnInc !== null && sumTncnInc !== undefined
      ? { total_period_tncn_tax_minor: sumTncnInc }
      : {}),
    ...(hasSumTaxPaid && sumTaxPaid !== null && sumTaxPaid !== undefined
      ? { total_period_tax_paid_minor: sumTaxPaid }
      : {}),
    ...(hasSumUnpaidTax && sumUnpaidTax !== null && sumUnpaidTax !== undefined
      ? { total_unpaid_tax_minor: sumUnpaidTax }
      : {}),
    ...(hasSumUnpaidVat && sumUnpaidVat !== null && sumUnpaidVat !== undefined
      ? { total_unpaid_vat_tax_minor: sumUnpaidVat }
      : {}),
    ...(hasSumUnpaidTncn && sumUnpaidTncn !== null && sumUnpaidTncn !== undefined
      ? { total_unpaid_tncn_tax_minor: sumUnpaidTncn }
      : {}),
    ...(hasSumUnpaidTaxCount && sumUnpaidTaxCount !== null && sumUnpaidTaxCount !== undefined
      ? { unpaid_tax_entry_count: sumUnpaidTaxCount }
      : {}),
    ...(hasPartnersUnpaidTax && partnersUnpaidTax !== null && partnersUnpaidTax !== undefined
      ? { partners_with_unpaid_tax_count: partnersUnpaidTax }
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
    ...(hasPartnersOverdue && partnersOverdue !== null && partnersOverdue !== undefined
      ? { partners_with_overdue_count: partnersOverdue }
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
    ...(hasCollabCount && collabCount !== null && collabCount !== undefined
      ? { collaborator_count: collabCount }
      : {}),
    uninitialized_vendor_count: uninitializedCount,
    sub_ledger_count: subLedgerCount,
  };

  return {
    authorization_date: authorizationDate,
    ...(periodWindow ? { period_window: periodWindow } : {}),
    allowed_actions: {
      visibility_scope: visibilityScope,
      can_view: true,
      can_record: canRecord,
      can_reconcile: canReconcile,
      can_manage_project_assignments: canManage,
      ...(hasCanManagePeriods && canManagePeriods !== null && canManagePeriods !== undefined
        ? { can_manage_periods: canManagePeriods }
        : {}),
      ...(hasCanManageTaxType && canManageTaxType !== null && canManageTaxType !== undefined
        ? { can_manage_partner_tax_type: canManageTaxType }
        : {}),
      can_view_shared_advance: canViewShared,
      can_fund_vendor_advance: canFund,
      can_record_vendor_refund: canRefund,
      can_apply_vendor_advance: canApply,
      active_assigned_project_count: activeAssignedCount,
    },
    summary,
    ...(nonProjectSummary ? { non_project_summary: nonProjectSummary } : {}),
    filters: {
      search,
      active,
      balance_filter: balanceFilter,
      project_id: filterProjectId,
      accountant_ref: filterAccountantRef,
      ledger_scope: filterLedgerScope,
      contract_type: filterContractType,
      ...(hasFilterKind && filterKind ? { partner_kind: filterKind } : {}),
      ...(hasFilterTax && filterTax ? { tax_type: filterTax } : {}),
      ...(hasFilterGroup && filterGroup ? { group_by: filterGroup } : {}),
      ...(hasFilterOverdue && filterOverdue !== null && filterOverdue !== undefined
        ? { overdue_only: filterOverdue }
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

function parseDetailSubLedgerProjection(value: unknown): VendorFinanceDetailSubLedger | null {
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
    ? isCanonicalUiVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const ledgerScope = ledgerScopeVal(value.ledger_scope);
  const projectId = nullableProjectIdStr(value.project_id);
  const projectDisplayName = nullableStr(value.project_display_name);
  const projectActive = nullableBoolVal(value.project_active);
  const accountantRef = nullableUuidStr(value.accountant_ref);
  const responsibleName = nullableStr(value.responsible_accountant_display_name);
  const contractType = contractTypeVal(value.contract_type);
  const isActiveAssignment = boolVal(value.is_active_assignment);
  const currentBalance = signedMoneyStr(value.current_balance_minor);
  const direction = balanceDirectionVal(value.balance_direction);
  const hasOverduePay = "overdue_payable_minor" in value;
  const overduePay = hasOverduePay ? nonNegativeMoneyStr(value.overdue_payable_minor) : undefined;
  const hasOverdueCount = "overdue_entry_count" in value;
  const overdueCount = hasOverdueCount ? nonNegInt(value.overdue_entry_count) : undefined;
  const hasSlUnpaidTax = "unpaid_tax_minor" in value;
  const slUnpaidTax = hasSlUnpaidTax ? signedMoneyStr(value.unpaid_tax_minor) : undefined;
  const hasSlUnpaidVat = "unpaid_vat_tax_minor" in value;
  const slUnpaidVat = hasSlUnpaidVat ? signedMoneyStr(value.unpaid_vat_tax_minor) : undefined;
  const hasSlUnpaidTncn = "unpaid_tncn_tax_minor" in value;
  const slUnpaidTncn = hasSlUnpaidTncn ? signedMoneyStr(value.unpaid_tncn_tax_minor) : undefined;
  const hasSlUnpaidTaxCnt = "unpaid_tax_entry_count" in value;
  const slUnpaidTaxCnt = hasSlUnpaidTaxCnt ? nonNegInt(value.unpaid_tax_entry_count) : undefined;
  const latestSeq = nonNegInt(value.latest_sequence);
  const entryCount = nonNegInt(value.entry_count);
  const hasOpening = boolVal(value.has_opening_entry);
  const eligible = boolVal(value.eligible_for_opening);
  const canRecordEntry = boolVal(value.can_record_entry);
  const canReconcile = boolVal(value.can_reconcile);
  const canClassify = boolVal(value.can_classify_contract_type);
  const canApplyVendorAdvance =
    "can_apply_vendor_advance" in value
      ? boolVal(value.can_apply_vendor_advance)
      : Boolean(canRecordEntry) &&
        ledgerScope === "PROJECT_ACCOUNTANT" &&
        (contractType === "SEASONAL" || contractType === "OFFICIAL") &&
        direction === "PAYABLE";
  const classification =
    value.classification === null
      ? null
      : parseSubLedgerClassificationProjection(value.classification);

  if (
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    ledgerScope === null ||
    projectId === undefined ||
    projectDisplayName === undefined ||
    projectActive === undefined ||
    accountantRef === undefined ||
    responsibleName === undefined ||
    contractType === null ||
    isActiveAssignment === null ||
    currentBalance === null ||
    direction === null ||
    (hasOverduePay && overduePay === null) ||
    (hasOverdueCount && overdueCount === null) ||
    (hasSlUnpaidTax && slUnpaidTax === null) ||
    (hasSlUnpaidVat && slUnpaidVat === null) ||
    (hasSlUnpaidTncn && slUnpaidTncn === null) ||
    (hasSlUnpaidTaxCnt && slUnpaidTaxCnt === null) ||
    latestSeq === null ||
    entryCount === null ||
    hasOpening === null ||
    eligible === null ||
    canRecordEntry === null ||
    canReconcile === null ||
    canClassify === null ||
    canApplyVendorAdvance === null ||
    (value.classification !== null && classification === null)
  ) {
    return null;
  }

  return {
    ...(hasPartnerKind && partnerKind ? { partner_kind: partnerKind } : {}),
    ...(hasPartnerId && partnerId ? { partner_id: partnerId } : {}),
    ledger_scope: ledgerScope,
    project_id: projectId,
    project_display_name: projectDisplayName,
    project_active: projectActive,
    accountant_ref: accountantRef,
    responsible_accountant_display_name: responsibleName,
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
    ...(hasSlUnpaidTax && slUnpaidTax !== null && slUnpaidTax !== undefined
      ? { unpaid_tax_minor: slUnpaidTax }
      : {}),
    ...(hasSlUnpaidVat && slUnpaidVat !== null && slUnpaidVat !== undefined
      ? { unpaid_vat_tax_minor: slUnpaidVat }
      : {}),
    ...(hasSlUnpaidTncn && slUnpaidTncn !== null && slUnpaidTncn !== undefined
      ? { unpaid_tncn_tax_minor: slUnpaidTncn }
      : {}),
    ...(hasSlUnpaidTaxCnt && slUnpaidTaxCnt !== null && slUnpaidTaxCnt !== undefined
      ? { unpaid_tax_entry_count: slUnpaidTaxCnt }
      : {}),
    latest_sequence: latestSeq,
    entry_count: entryCount,
    has_opening_entry: hasOpening,
    eligible_for_opening: eligible,
    can_record_entry: canRecordEntry,
    can_reconcile: canReconcile,
    can_classify_contract_type: canClassify,
    can_apply_vendor_advance: canApplyVendorAdvance,
    classification,
  };
}

export function parseVendorDetailEnvelope(
  envelope: unknown,
): VendorFinanceVendorDetailResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
      [
        "authorization_date",
        "allowed_actions",
        "selected_sub_ledger",
        "sub_ledgers",
        "vendor",
      ],
      ["partner"],
    ) ||
    !isRecord(data.allowed_actions) ||
    !requiredAndOptionalKeysOnly(
      data.allowed_actions,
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
    !Array.isArray(data.allowed_actions.allowed_entry_types) ||
    !Array.isArray(data.sub_ledgers) ||
    !isRecord(data.vendor) ||
    !requiredAndOptionalKeysOnly(
      data.vendor,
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
    !isRecord(data.vendor.totals) ||
    !requiredAndOptionalKeysOnly(
      data.vendor.totals,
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
    !Array.isArray(data.vendor.recent_reconciliations)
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
  if ("partner" in data) {
    const p = data.partner;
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
    const pKind = partnerKindVal(p.partner_kind);
    const pId = isCanonicalUiVendorId(p.partner_id) ? p.partner_id : null;
    const pName = nonEmptyStr(p.display_name);
    const pActive = boolVal(p.active);
    const pTax = nullableTaxTypeVal(p.tax_type);
    const hasPRate = "default_tax_rate_bps" in p;
    const pRate = hasPRate ? taxRateBpsVal(p.default_tax_rate_bps) : undefined;
    if (
      pKind === null ||
      pId === null ||
      pName === null ||
      pActive === null ||
      pTax === undefined ||
      (hasPRate && pRate === null)
    ) {
      return null;
    }
    partnerSummary = {
      partner_kind: pKind,
      partner_id: pId,
      display_name: pName,
      active: pActive,
      tax_type: pTax,
      ...(hasPRate && pRate !== null && pRate !== undefined ? { default_tax_rate_bps: pRate } : {}),
    };
  }

  const authorizationDate = dateStr(data.authorization_date);
  const visibilityScope = visibilityScopeVal(data.allowed_actions.visibility_scope);
  const canView = boolVal(data.allowed_actions.can_view);
  const canRecord = boolVal(data.allowed_actions.can_record);
  const canReconcile = boolVal(data.allowed_actions.can_reconcile);
  const canManage = boolVal(data.allowed_actions.can_manage_project_assignments);
  const hasCanManagePeriods = "can_manage_periods" in data.allowed_actions;
  const canManagePeriods = hasCanManagePeriods
    ? boolVal(data.allowed_actions.can_manage_periods)
    : undefined;
  const hasCanManageTaxType = "can_manage_partner_tax_type" in data.allowed_actions;
  const canManageTaxType = hasCanManageTaxType
    ? boolVal(data.allowed_actions.can_manage_partner_tax_type)
    : undefined;
  const canViewShared =
    "can_view_shared_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_view_shared_advance)
      : true;
  const canFund =
    "can_fund_vendor_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_fund_vendor_advance)
      : visibilityScope === "ALL" && Boolean(canRecord);
  const canRefund =
    "can_record_vendor_refund" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_record_vendor_refund)
      : visibilityScope === "ALL" && Boolean(canRecord);
  const canApply =
    "can_apply_vendor_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_apply_vendor_advance)
      : canRecord;
  const allowedEntryTypes: NormalVendorFinanceEntryType[] = [];
  for (const rawType of data.allowed_actions.allowed_entry_types) {
    if (
      typeof rawType !== "string" ||
      !(VFIN_UI_NORMAL_ENTRY_TYPES as readonly string[]).includes(rawType)
    ) {
      return null;
    }
    allowedEntryTypes.push(rawType as NormalVendorFinanceEntryType);
  }

  const selectedSubLedger =
    data.selected_sub_ledger === null
      ? null
      : parseDetailSubLedgerProjection(data.selected_sub_ledger);
  if (data.selected_sub_ledger !== null && selectedSubLedger === null) {
    return null;
  }

  const subLedgers: VendorFinanceDetailSubLedger[] = [];
  for (const rawSub of data.sub_ledgers) {
    const parsedSub = parseDetailSubLedgerProjection(rawSub);
    if (!parsedSub) return null;
    subLedgers.push(parsedSub);
  }

  const v = data.vendor;
  const hasVKind = "partner_kind" in v;
  const vKind = hasVKind ? partnerKindVal(v.partner_kind) : undefined;
  const hasVPid = "partner_id" in v;
  const vPid = hasVPid
    ? isCanonicalUiVendorId(v.partner_id)
      ? v.partner_id
      : null
    : undefined;
  const vendorId = isCanonicalUiVendorId(v.vendor_id) ? v.vendor_id : null;
  const displayName = nonEmptyStr(v.display_name);
  const active = boolVal(v.active);
  const hasVTax = "tax_type" in v;
  const vTax = hasVTax ? nullableTaxTypeVal(v.tax_type) : undefined;
  const hasVRate = "default_tax_rate_bps" in v;
  const vRate = hasVRate ? taxRateBpsVal(v.default_tax_rate_bps) : undefined;
  const sharedBalance =
    "shared_advance_balance_minor" in v
      ? nonNegativeMoneyStr(v.shared_advance_balance_minor)
      : "0";
  const sharedLatestSeq =
    "shared_advance_latest_sequence" in v
      ? nonNegInt(v.shared_advance_latest_sequence)
      : 0;
  const sharedMovementCount =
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
  const vUnpaidTax = hasVUnpaidTax ? signedMoneyStr(v.unpaid_tax_minor) : undefined;
  const hasVUnpaidVat = "unpaid_vat_tax_minor" in v;
  const vUnpaidVat = hasVUnpaidVat ? signedMoneyStr(v.unpaid_vat_tax_minor) : undefined;
  const hasVUnpaidTncn = "unpaid_tncn_tax_minor" in v;
  const vUnpaidTncn = hasVUnpaidTncn ? signedMoneyStr(v.unpaid_tncn_tax_minor) : undefined;
  const hasVUnpaidTaxCnt = "unpaid_tax_entry_count" in v;
  const vUnpaidTaxCnt = hasVUnpaidTaxCnt ? nonNegInt(v.unpaid_tax_entry_count) : undefined;
  const hasVTotalUnpaidTax = "total_unpaid_tax_minor" in v;
  const vTotalUnpaidTax = hasVTotalUnpaidTax ? signedMoneyStr(v.total_unpaid_tax_minor) : undefined;
  const hasVTotalUnpaidVat = "total_unpaid_vat_tax_minor" in v;
  const vTotalUnpaidVat = hasVTotalUnpaidVat
    ? signedMoneyStr(v.total_unpaid_vat_tax_minor)
    : undefined;
  const hasVTotalUnpaidTncn = "total_unpaid_tncn_tax_minor" in v;
  const vTotalUnpaidTncn = hasVTotalUnpaidTncn
    ? signedMoneyStr(v.total_unpaid_tncn_tax_minor)
    : undefined;
  const hasVTotalUnpaidTaxCnt = "total_unpaid_tax_entry_count" in v;
  const vTotalUnpaidTaxCnt = hasVTotalUnpaidTaxCnt
    ? nonNegInt(v.total_unpaid_tax_entry_count)
    : undefined;
  const latestSeq = nonNegInt(v.latest_sequence);
  const entryCount = nonNegInt(v.entry_count);
  const hasOpening = boolVal(v.has_opening_entry);
  const eligible = boolVal(v.eligible_for_opening);

  const t = v.totals as Record<string, unknown>;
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
  const reversedCount = nonNegInt(t.reversed_entry_count);
  const hasTTaxInc = "tax_incurred_minor" in t;
  const tTaxInc = hasTTaxInc ? signedMoneyStr(t.tax_incurred_minor) : undefined;
  const hasTTaxPaid = "tax_paid_minor" in t;
  const tTaxPaid = hasTTaxPaid ? signedMoneyStr(t.tax_paid_minor) : undefined;
  const hasTUnpaidTax = "unpaid_tax_minor" in t;
  const tUnpaidTax = hasTUnpaidTax ? signedMoneyStr(t.unpaid_tax_minor) : undefined;

  const latestRec =
    v.latest_reconciliation === null
      ? null
      : parseReconciliationProjection(v.latest_reconciliation);

  const recentRecs: VendorFinanceReconciliationProjection[] = [];
  for (const item of v.recent_reconciliations as unknown[]) {
    const projected = parseReconciliationProjection(item);
    if (!projected) return null;
    recentRecs.push(projected);
  }

  if (
    authorizationDate === null ||
    visibilityScope === null ||
    canView !== true ||
    canRecord === null ||
    canReconcile === null ||
    canManage === null ||
    (hasCanManagePeriods && canManagePeriods === null) ||
    (hasCanManageTaxType && canManageTaxType === null) ||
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
    (hasVRate && vRate === null) ||
    sharedBalance === null ||
    sharedLatestSeq === null ||
    sharedMovementCount === null ||
    currentBalance === null ||
    direction === null ||
    (hasVOverduePay && vOverduePay === null) ||
    (hasVOverdueCount && vOverdueCount === null) ||
    (hasVTotalOverduePay && vTotalOverduePay === null) ||
    (hasVTotalOverdueCount && vTotalOverdueCount === null) ||
    (hasVUnpaidTax && vUnpaidTax === null) ||
    (hasVUnpaidVat && vUnpaidVat === null) ||
    (hasVUnpaidTncn && vUnpaidTncn === null) ||
    (hasVUnpaidTaxCnt && vUnpaidTaxCnt === null) ||
    (hasVTotalUnpaidTax && vTotalUnpaidTax === null) ||
    (hasVTotalUnpaidVat && vTotalUnpaidVat === null) ||
    (hasVTotalUnpaidTncn && vTotalUnpaidTncn === null) ||
    (hasVTotalUnpaidTaxCnt && vTotalUnpaidTaxCnt === null) ||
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
    reversedCount === null ||
    (hasTTaxInc && tTaxInc === null) ||
    (hasTTaxPaid && tTaxPaid === null) ||
    (hasTUnpaidTax && tUnpaidTax === null) ||
    (v.latest_reconciliation !== null && latestRec === null)
  ) {
    return null;
  }

  const totals: VendorFinanceCategoryTotals = {
    opening_payable_minor: openingPayable,
    opening_advance_minor: openingAdvance,
    debt_recorded_minor: debtRecorded,
    payroll_recorded_minor: payrollRecorded,
    payment_recorded_minor: paymentRecorded,
    advance_recorded_minor: advanceRecorded,
    advance_offset_recorded_minor: advanceOffsetRecorded,
    adjustment_increase_minor: adjustmentInc,
    adjustment_decrease_minor: adjustmentDec,
    reversed_entry_count: reversedCount,
    ...(hasTTaxInc && tTaxInc !== null && tTaxInc !== undefined
      ? { tax_incurred_minor: tTaxInc }
      : {}),
    ...(hasTTaxPaid && tTaxPaid !== null && tTaxPaid !== undefined
      ? { tax_paid_minor: tTaxPaid }
      : {}),
    ...(hasTUnpaidTax && tUnpaidTax !== null && tUnpaidTax !== undefined
      ? { unpaid_tax_minor: tUnpaidTax }
      : {}),
  };

  return {
    authorization_date: authorizationDate,
    allowed_actions: {
      visibility_scope: visibilityScope,
      can_view: true,
      can_record: canRecord,
      can_reconcile: canReconcile,
      can_manage_project_assignments: canManage,
      ...(hasCanManagePeriods && canManagePeriods !== null && canManagePeriods !== undefined
        ? { can_manage_periods: canManagePeriods }
        : {}),
      ...(hasCanManageTaxType && canManageTaxType !== null && canManageTaxType !== undefined
        ? { can_manage_partner_tax_type: canManageTaxType }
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
      ...(hasVRate && vRate !== null && vRate !== undefined ? { default_tax_rate_bps: vRate } : {}),
      shared_advance_balance_minor: sharedBalance,
      shared_advance_latest_sequence: sharedLatestSeq,
      shared_advance_movement_count: sharedMovementCount,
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
      ...(hasVTotalOverdueCount &&
      vTotalOverdueCount !== null &&
      vTotalOverdueCount !== undefined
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
      ...(hasVUnpaidTaxCnt && vUnpaidTaxCnt !== null && vUnpaidTaxCnt !== undefined
        ? { unpaid_tax_entry_count: vUnpaidTaxCnt }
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
      ...(hasVTotalUnpaidTaxCnt && vTotalUnpaidTaxCnt !== null && vTotalUnpaidTaxCnt !== undefined
        ? { total_unpaid_tax_entry_count: vTotalUnpaidTaxCnt }
        : {}),
      latest_sequence: latestSeq,
      entry_count: entryCount,
      has_opening_entry: hasOpening,
      eligible_for_opening: eligible,
      totals,
      latest_reconciliation: latestRec,
      recent_reconciliations: recentRecs,
    },
  };
}

export function parseVendorEntriesPageEnvelope(
  envelope: unknown,
): VendorFinanceEntriesPageResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
      [
        "authorization_date",
        "vendor_id",
        "page_size",
        "has_more",
        "next_cursor",
        "entries",
      ],
      ["partner_kind", "partner_id", "as_of_date"],
    ) ||
    !Array.isArray(data.entries)
  ) {
    return null;
  }

  const authorizationDate = dateStr(data.authorization_date);
  const hasPartnerKind = "partner_kind" in data;
  const partnerKind = hasPartnerKind ? partnerKindVal(data.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in data;
  const partnerId = hasPartnerId
    ? isCanonicalUiVendorId(data.partner_id)
      ? data.partner_id
      : null
    : undefined;
  const hasAsOfDate = "as_of_date" in data;
  const asOfDate = hasAsOfDate ? dateStr(data.as_of_date) : undefined;
  const vendorId = isCanonicalUiVendorId(data.vendor_id) ? data.vendor_id : null;
  const pageSize = posInt(data.page_size);
  const hasMore = boolVal(data.has_more);
  const nextCursor =
    data.next_cursor === null
      ? null
      : typeof data.next_cursor === "string" && CURSOR_TOKEN_REGEX.test(data.next_cursor)
        ? data.next_cursor
        : undefined;

  if (
    authorizationDate === null ||
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    (hasAsOfDate && asOfDate === null) ||
    vendorId === null ||
    pageSize === null ||
    hasMore === null ||
    nextCursor === undefined ||
    (hasMore && nextCursor === null) ||
    (!hasMore && nextCursor !== null)
  ) {
    return null;
  }

  const entries: VendorFinanceEntryProjection[] = [];
  for (const item of data.entries) {
    const projected = parseEntryProjection(item);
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
    next_cursor: nextCursor,
    entries,
  };
}

export function parseSingleEntryEnvelope(
  envelope: unknown,
): VendorFinanceSingleEntryResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, ["authorization_date", "allowed_actions", "entry"]) ||
    !isRecord(data.allowed_actions) ||
    !exactKeys(data.allowed_actions, ["visibility_scope", "can_view", "can_record"])
  ) {
    return null;
  }
  const authorizationDate = dateStr(data.authorization_date);
  const visibilityScope = visibilityScopeVal(data.allowed_actions.visibility_scope);
  const canView = boolVal(data.allowed_actions.can_view);
  const canRecord = boolVal(data.allowed_actions.can_record);
  const entry = parseEntryProjection(data.entry);
  if (
    authorizationDate === null ||
    visibilityScope === null ||
    canView !== true ||
    canRecord === null ||
    entry === null
  ) {
    return null;
  }
  return {
    authorization_date: authorizationDate,
    allowed_actions: {
      visibility_scope: visibilityScope,
      can_view: true,
      can_record: canRecord,
    },
    entry,
  };
}

export function buildPreviewEntriesBatchRequest(
  items: readonly VendorFinanceBatchEntryInputItem[],
):
  | {
      ok: true;
      request: {
        headers: Record<string, string>;
        body: PreviewVendorFinanceEntriesBatchBody;
      };
    }
  | { ok: false; message: string } {
  if (!Array.isArray(items) || items.length < 1) {
    return { ok: false, message: "Cần tối thiểu 1 dòng hợp lệ để kiểm tra." };
  }
  if (items.length > 500) {
    return { ok: false, message: "Mỗi lô import chỉ hỗ trợ tối đa 500 dòng." };
  }
  return {
    ok: true,
    request: {
      headers: { "content-type": "application/json" },
      body: { items },
    },
  };
}

export function buildRecordEntriesBatchRequest(input: {
  items: readonly VendorFinanceBatchEntryInputItem[];
  batch_reason: string;
  idempotency_key: string;
}):
  | {
      ok: true;
      request: {
        headers: Record<string, string>;
        body: RecordVendorFinanceEntriesBatchBody;
      };
    }
  | { ok: false; message: string } {
  if (!Array.isArray(input.items) || input.items.length < 1) {
    return { ok: false, message: "Cần tối thiểu 1 dòng hợp lệ để hạch toán hàng loạt." };
  }
  if (input.items.length > 500) {
    return { ok: false, message: "Mỗi lô import chỉ hỗ trợ tối đa 500 dòng." };
  }
  const trimmedReason = input.batch_reason.trim();
  if (trimmedReason.length < 1 || trimmedReason.length > VFIN_UI_MAX_REASON_LENGTH) {
    return { ok: false, message: "Vui lòng nhập lý do chung cho lô chứng từ (1–4000 ký tự)." };
  }
  if (!isUuidString(input.idempotency_key)) {
    return { ok: false, message: "Khóa chống trùng lặp (idempotency_key) không hợp lệ." };
  }
  const key = input.idempotency_key.toLowerCase();
  return {
    ok: true,
    request: {
      headers: {
        "content-type": "application/json",
        "idempotency-key": key,
      },
      body: {
        items: input.items,
        batch_reason: trimmedReason,
        idempotency_key: key,
      },
    },
  };
}

function nullableRawStringVal(value: unknown): string | null | undefined {
  if (value === null) return null;
  return typeof value === "string" ? value : undefined;
}

export function parseEntriesBatchPreviewEnvelope(
  envelope: unknown,
): VendorFinanceBatchPreviewResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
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
    !Array.isArray(data.rows) ||
    !Array.isArray(data.errors)
  ) {
    return null;
  }

  const totalRows = posInt(data.total_rows);
  const validRows = nonNegInt(data.valid_rows);
  const invalidRows = nonNegInt(data.invalid_rows);
  const canCommit = boolVal(data.can_commit);
  const totalPositive = nonNegativeMoneyStr(data.total_positive_minor);
  const totalNegative = nonNegativeMoneyStr(data.total_negative_minor);
  const netDelta = signedMoneyStr(data.net_delta_minor);
  const hasTotalTax = "total_tax_minor" in data;
  const totalTax = hasTotalTax ? nonNegativeMoneyStr(data.total_tax_minor) : undefined;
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
  for (const rawRow of data.rows) {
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
    const errorCode = nullableRawStringVal(rawRow.error_code);
    const errorMessage = nullableRawStringVal(rawRow.error_message);
    const partnerKind =
      rawRow.partner_kind === null ? null : partnerKindVal(rawRow.partner_kind);
    const partnerId = nullableRawStringVal(rawRow.partner_id);
    const partnerName = nullableRawStringVal(rawRow.partner_display_name);
    const projectId = nullableRawStringVal(rawRow.project_id);
    const projectName = nullableRawStringVal(rawRow.project_display_name);
    const periodId = nullableRawStringVal(rawRow.period_id);
    const periodCode = nullableRawStringVal(rawRow.period_code);
    const periodLabel = nullableRawStringVal(rawRow.period_label);
    const acctId =
      rawRow.responsible_accountant_user_id === null
        ? null
        : uuidStr(rawRow.responsible_accountant_user_id);
    const acctName = nullableRawStringVal(rawRow.responsible_accountant_display_name);
    const contractType =
      rawRow.contract_type === null
        ? null
        : rawRow.contract_type === "SEASONAL" || rawRow.contract_type === "OFFICIAL"
          ? rawRow.contract_type
          : undefined;
    const entryType =
      rawRow.entry_type === null
        ? null
        : typeof rawRow.entry_type === "string" &&
            (VFIN_UI_DIALOG_RECORD_ENTRY_TYPES as readonly string[]).includes(rawRow.entry_type)
          ? (rawRow.entry_type as NormalVendorFinanceEntryType)
          : undefined;
    const amountMinor = nullableRawStringVal(rawRow.amount_minor);
    const effectiveDate = nullableRawStringVal(rawRow.effective_date);
    const dueDate = nullableRawStringVal(rawRow.due_date);
    const refDocNo = nullableRawStringVal(rawRow.reference_document_no);
    const reason = nullableRawStringVal(rawRow.reason);
    const balanceBefore =
      rawRow.balance_before_minor === null ? null : signedMoneyStr(rawRow.balance_before_minor);
    const balanceDelta =
      rawRow.balance_delta_minor === null ? null : signedMoneyStr(rawRow.balance_delta_minor);
    const balanceAfter =
      rawRow.balance_after_minor === null ? null : signedMoneyStr(rawRow.balance_after_minor);
    const projectedSeq =
      rawRow.projected_sequence === null ? null : posInt(rawRow.projected_sequence);
    const existingSubledger = boolVal(rawRow.existing_subledger);
    const hasRowTaxType = "tax_type" in rawRow;
    const rowTaxType = hasRowTaxType ? nullableTaxTypeVal(rawRow.tax_type) : undefined;
    const hasRowTaxRate = "tax_rate_bps" in rawRow;
    const rowTaxRate = hasRowTaxRate
      ? rawRow.tax_rate_bps === null
        ? null
        : taxRateBpsVal(rawRow.tax_rate_bps)
      : undefined;
    const hasRowTaxAmt = "tax_amount_minor" in rawRow;
    const rowTaxAmt = hasRowTaxAmt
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

    if (
      rowIndex === null ||
      rowNumber === null ||
      valid === null ||
      errorCode === undefined ||
      errorMessage === undefined ||
      (partnerKind === null && rawRow.partner_kind !== null) ||
      partnerId === undefined ||
      partnerName === undefined ||
      projectId === undefined ||
      projectName === undefined ||
      periodId === undefined ||
      periodCode === undefined ||
      periodLabel === undefined ||
      (acctId === null && rawRow.responsible_accountant_user_id !== null) ||
      acctName === undefined ||
      contractType === undefined ||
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
      existingSubledger === null ||
      (hasRowTaxType && rowTaxType === undefined) ||
      (hasRowTaxRate && rowTaxRate === null && rawRow.tax_rate_bps !== null) ||
      (hasRowTaxAmt && rowTaxAmt === null && rawRow.tax_amount_minor !== null) ||
      (hasRowTaxDelta && rowTaxDelta === null && rawRow.tax_signed_delta_minor !== null)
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
      partner_display_name: partnerName,
      project_id: projectId,
      project_display_name: projectName,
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
      ...(hasRowTaxType && rowTaxType !== undefined ? { tax_type: rowTaxType } : {}),
      ...(hasRowTaxRate && rowTaxRate !== undefined ? { tax_rate_bps: rowTaxRate } : {}),
      ...(hasRowTaxAmt && rowTaxAmt !== undefined ? { tax_amount_minor: rowTaxAmt } : {}),
      ...(hasRowTaxDelta && rowTaxDelta !== undefined
        ? { tax_signed_delta_minor: rowTaxDelta }
        : {}),
    });
  }

  const errors: VendorFinanceBatchPreviewError[] = [];
  for (const rawErr of data.errors) {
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

export function parseEntriesBatchRecordEnvelope(
  envelope: unknown,
): VendorFinanceBatchRecordResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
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
    !Array.isArray(data.entries)
  ) {
    return null;
  }

  const batchId = uuidStr(data.batch_id);
  const entryCount = posInt(data.entry_count);
  const totalPositive = nonNegativeMoneyStr(data.total_positive_minor);
  const totalNegative = nonNegativeMoneyStr(data.total_negative_minor);
  const netDelta = signedMoneyStr(data.net_delta_minor);
  const hasTotalTax = "total_tax_minor" in data;
  const totalTax = hasTotalTax ? nonNegativeMoneyStr(data.total_tax_minor) : undefined;
  const replayed = boolVal(data.replayed);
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
  for (const rawEntry of data.entries) {
    const entry = parseEntryProjection(rawEntry);
    if (!entry) return null;
    entries.push(entry);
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

export function parseTaxSettlementProjection(
  value: unknown,
): VendorFinanceTaxSettlementProjection | null {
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
    typeof value.document_no === "string" && TAX_SETTLEMENT_DOC_NO_REGEX.test(value.document_no)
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
  const totalTaxAmountMinor = positiveMoneyStr(value.total_tax_amount_minor);
  const signedTaxSettledMinor = signedMoneyStr(value.signed_tax_settled_minor);
  const refDocNo = nullableStr(value.reference_document_no);
  const reason = nonEmptyStr(value.reason);
  const reversesId = nullableUuidStr(value.reverses_settlement_id);
  const reversesDocNo = nullableStr(value.reverses_document_no);
  const reversedById = nullableUuidStr(value.reversed_by_settlement_id);
  const reversedByDocNo = nullableStr(value.reversed_by_document_no);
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
    totalTaxAmountMinor === null ||
    signedTaxSettledMinor === null ||
    refDocNo === undefined ||
    reason === null ||
    reversesId === undefined ||
    reversesDocNo === undefined ||
    reversedById === undefined ||
    reversedByDocNo === undefined ||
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
    total_tax_amount_minor: totalTaxAmountMinor,
    signed_tax_settled_minor: signedTaxSettledMinor,
    reference_document_no: refDocNo,
    reason,
    reverses_settlement_id: reversesId,
    reverses_document_no: reversesDocNo,
    reversed_by_settlement_id: reversedById,
    reversed_by_document_no: reversedByDocNo,
    created_by_display_name: createdBy,
    created_at: createdAt,
  };
}

export function parseRecordEntryEnvelope(
  envelope: unknown,
): {
  entry: VendorFinanceEntryProjection;
  replayed: boolean;
} | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (!isRecord(data) || !exactKeys(data, ["entry", "replayed"])) {
    return null;
  }
  const entry = parseEntryProjection(data.entry);
  const replayed = boolVal(data.replayed);
  if (!entry || replayed === null) {
    return null;
  }
  return { entry, replayed };
}

export function parseUpdateEntryTaxEnvelope(
  envelope: unknown,
): { entry: VendorFinanceEntryProjection; replayed: boolean } | null {
  return parseRecordEntryEnvelope(envelope);
}

export function parseSettleTaxEntriesEnvelope(
  envelope: unknown,
): VendorFinanceSettleTaxEntriesResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (!isRecord(data) || !exactKeys(data, ["settlement", "entries", "replayed"])) {
    return null;
  }
  const settlement = parseTaxSettlementProjection(data.settlement);
  const replayed = boolVal(data.replayed);
  if (!settlement || replayed === null || !Array.isArray(data.entries)) {
    return null;
  }
  const entries: VendorFinanceEntryProjection[] = [];
  for (const rawEntry of data.entries) {
    const entry = parseEntryProjection(rawEntry);
    if (!entry) return null;
    entries.push(entry);
  }
  return { settlement, entries, replayed };
}

export function parseReverseTaxSettlementEnvelope(
  envelope: unknown,
): VendorFinanceReverseTaxSettlementResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, ["reversal_settlement", "reversed_settlement", "entries", "replayed"])
  ) {
    return null;
  }
  const revSettle = parseTaxSettlementProjection(data.reversal_settlement);
  const origSettle = parseTaxSettlementProjection(data.reversed_settlement);
  const replayed = boolVal(data.replayed);
  if (!revSettle || !origSettle || replayed === null || !Array.isArray(data.entries)) {
    return null;
  }
  const entries: VendorFinanceEntryProjection[] = [];
  for (const rawEntry of data.entries) {
    const entry = parseEntryProjection(rawEntry);
    if (!entry) return null;
    entries.push(entry);
  }
  return {
    reversal_settlement: revSettle,
    reversed_settlement: origSettle,
    entries,
    replayed,
  };
}

export function parseTaxLedgerItemsEnvelope(
  envelope: unknown,
): VendorFinanceTaxLedgerItemsResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, ["authorization_date", "summary", "items"]) ||
    !isRecord(data.summary) ||
    !exactKeys(data.summary, [
      "unpaid_total_minor",
      "unpaid_vat_minor",
      "unpaid_tncn_minor",
      "paid_total_minor",
      "paid_vat_minor",
      "paid_tncn_minor",
      "unpaid_count",
      "paid_count",
    ]) ||
    !Array.isArray(data.items)
  ) {
    return null;
  }
  const authorizationDate = dateStr(data.authorization_date);
  const unpaidTotal = nonNegativeMoneyStr(data.summary.unpaid_total_minor);
  const unpaidVat = nonNegativeMoneyStr(data.summary.unpaid_vat_minor);
  const unpaidTncn = nonNegativeMoneyStr(data.summary.unpaid_tncn_minor);
  const paidTotal = nonNegativeMoneyStr(data.summary.paid_total_minor);
  const paidVat = nonNegativeMoneyStr(data.summary.paid_vat_minor);
  const paidTncn = nonNegativeMoneyStr(data.summary.paid_tncn_minor);
  const unpaidCount = nonNegInt(data.summary.unpaid_count);
  const paidCount = nonNegInt(data.summary.paid_count);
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
  for (const rawItem of data.items) {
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
    const docNo =
      typeof rawItem.document_no === "string" && DOCUMENT_NO_REGEX.test(rawItem.document_no)
        ? rawItem.document_no
        : null;
    const entryType =
      typeof rawItem.entry_type === "string" &&
      (VFIN_UI_ENTRY_TYPES as readonly string[]).includes(rawItem.entry_type)
        ? (rawItem.entry_type as VendorFinanceEntryType)
        : null;
    const pKind = partnerKindVal(rawItem.partner_kind);
    const pId = isCanonicalUiVendorId(rawItem.partner_id) ? rawItem.partner_id : null;
    const pName = nonEmptyStr(rawItem.partner_display_name);
    const projId = nullableProjectIdStr(rawItem.project_id);
    const projName = nullableStr(rawItem.project_display_name);
    const cType = contractTypeVal(rawItem.contract_type);
    const perId = nullableUuidStr(rawItem.period_id);
    const perCode = nullableStr(rawItem.period_code);
    const perLabel = nullableStr(rawItem.period_label);
    const effDate = dateStr(rawItem.effective_date);
    const baseAmt = positiveMoneyStr(rawItem.base_amount_minor);
    const tType = rawItem.tax_type === "VAT" || rawItem.tax_type === "TNCN" ? rawItem.tax_type : null;
    const tPayee =
      rawItem.tax_payee_kind === "PARTNER_VAT" || rawItem.tax_payee_kind === "STATE_PIT"
        ? rawItem.tax_payee_kind
        : null;
    const tRate = taxRateBpsVal(rawItem.tax_rate_bps);
    const tAmt = positiveMoneyStr(rawItem.tax_amount_minor);
    const tStatus =
      rawItem.tax_settlement_status === "UNPAID" || rawItem.tax_settlement_status === "PAID"
        ? rawItem.tax_settlement_status
        : null;
    const tPaidDate = nullableDateStr(rawItem.tax_paid_date);
    const tSettleId = nullableUuidStr(rawItem.tax_settlement_id);
    const tSettleDoc =
      rawItem.tax_settlement_document_no === null
        ? null
        : typeof rawItem.tax_settlement_document_no === "string" &&
            TAX_SETTLEMENT_DOC_NO_REGEX.test(rawItem.tax_settlement_document_no)
          ? rawItem.tax_settlement_document_no
          : undefined;
    const refDoc = nullableStr(rawItem.reference_document_no);
    const reason = nonEmptyStr(rawItem.reason);
    const itemCanSettle = boolVal(rawItem.can_settle_tax);
    const itemCanRevSettle = boolVal(rawItem.can_reverse_tax_settlement);
    if (
      entryId === null ||
      docNo === null ||
      entryType === null ||
      pKind === null ||
      pId === null ||
      pName === null ||
      projId === undefined ||
      projName === undefined ||
      cType === null ||
      perId === undefined ||
      perCode === undefined ||
      perLabel === undefined ||
      effDate === null ||
      baseAmt === null ||
      tType === null ||
      tPayee === null ||
      tRate === null ||
      tAmt === null ||
      tStatus === null ||
      tPaidDate === undefined ||
      tSettleId === undefined ||
      tSettleDoc === undefined ||
      refDoc === undefined ||
      reason === null ||
      itemCanSettle === null ||
      itemCanRevSettle === null
    ) {
      return null;
    }
    items.push({
      entry_id: entryId,
      document_no: docNo,
      entry_type: entryType,
      partner_kind: pKind,
      partner_id: pId,
      partner_display_name: pName,
      project_id: projId,
      project_display_name: projName,
      contract_type: cType,
      period_id: perId,
      period_code: perCode,
      period_label: perLabel,
      effective_date: effDate,
      base_amount_minor: baseAmt,
      tax_type: tType,
      tax_payee_kind: tPayee,
      tax_rate_bps: tRate,
      tax_amount_minor: tAmt,
      tax_settlement_status: tStatus,
      tax_paid_date: tPaidDate,
      tax_settlement_id: tSettleId,
      tax_settlement_document_no: tSettleDoc,
      reference_document_no: refDoc,
      reason,
      can_settle_tax: itemCanSettle,
      can_reverse_tax_settlement: itemCanRevSettle,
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

export function parseReverseEntryEnvelope(
  envelope: unknown,
): {
  reversal_entry: VendorFinanceEntryProjection;
  reversed_entry: VendorFinanceEntryProjection;
  reversal_movement?: VendorFinanceSharedAdvanceMovementProjection;
  reversed_movement?: VendorFinanceSharedAdvanceMovementProjection;
  shared_advance_balance_minor?: string;
  replayed: boolean;
} | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
      ["reversal_entry", "reversed_entry", "replayed"],
      ["reversal_movement", "reversed_movement", "shared_advance_balance_minor"],
    )
  ) {
    return null;
  }
  const reversal = parseEntryProjection(data.reversal_entry);
  const reversed = parseEntryProjection(data.reversed_entry);
  const replayed = boolVal(data.replayed);
  if (!reversal || !reversed || replayed === null) return null;

  const hasMovFields =
    "reversal_movement" in data ||
    "reversed_movement" in data ||
    "shared_advance_balance_minor" in data;
  if (hasMovFields) {
    const revMov = parseSharedAdvanceMovementProjection(data.reversal_movement);
    const origMov = parseSharedAdvanceMovementProjection(data.reversed_movement);
    const sharedBalance = nonNegativeMoneyStr(data.shared_advance_balance_minor);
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

export function parseSharedAdvanceMovementProjection(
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
  const vendorId = isCanonicalUiVendorId(value.vendor_id) ? value.vendor_id : null;
  const vendorDisplayNameSnapshot = nonEmptyStr(value.vendor_display_name_snapshot);
  const vendorActive = boolVal(value.vendor_active);
  const hasPartnerKind = "partner_kind" in value;
  const partnerKind = hasPartnerKind ? partnerKindVal(value.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in value;
  const partnerId = hasPartnerId
    ? isCanonicalUiVendorId(value.partner_id)
      ? value.partner_id
      : null
    : undefined;
  const hasPartnerName = "partner_display_name_snapshot" in value;
  const partnerName = hasPartnerName ? nonEmptyStr(value.partner_display_name_snapshot) : undefined;
  const hasPartnerActive = "partner_active" in value;
  const partnerActive = hasPartnerActive ? boolVal(value.partner_active) : undefined;
  const hasTaxType = "tax_type" in value;
  const taxType = hasTaxType ? nullableTaxTypeVal(value.tax_type) : undefined;
  const hasTaxPayee = "tax_payee_kind" in value;
  const taxPayee = hasTaxPayee ? nullableTaxPayeeVal(value.tax_payee_kind) : undefined;
  const hasTaxRateBps = "tax_rate_bps" in value;
  const taxRateBps = hasTaxRateBps ? taxRateBpsVal(value.tax_rate_bps) : undefined;
  const hasTaxAmt = "tax_amount_minor" in value;
  const taxAmt = hasTaxAmt ? nonNegativeMoneyStr(value.tax_amount_minor) : undefined;
  const hasTaxDelta = "tax_signed_delta_minor" in value;
  const taxDelta = hasTaxDelta ? signedMoneyStr(value.tax_signed_delta_minor) : undefined;
  const hasTaxSettleStatus = "tax_settlement_status" in value;
  const taxSettleStatus = hasTaxSettleStatus
    ? taxSettlementStatusVal(value.tax_settlement_status)
    : undefined;
  const hasTaxPaidDate = "tax_paid_date" in value;
  const taxPaidDate = hasTaxPaidDate ? nullableDateStr(value.tax_paid_date) : undefined;
  const hasTaxSettleId = "tax_settlement_id" in value;
  const taxSettleId = hasTaxSettleId ? nullableUuidStr(value.tax_settlement_id) : undefined;
  const hasTaxSettleDoc = "tax_settlement_document_no" in value;
  const taxSettleDoc = hasTaxSettleDoc
    ? value.tax_settlement_document_no === null
      ? null
      : typeof value.tax_settlement_document_no === "string" &&
          TAX_SETTLEMENT_DOC_NO_REGEX.test(value.tax_settlement_document_no)
        ? value.tax_settlement_document_no
        : undefined
    : undefined;
  const hasCanSettleTax = "can_settle_tax" in value;
  const canSettleTax = hasCanSettleTax ? boolVal(value.can_settle_tax) : undefined;
  const hasCanReverseTaxSettlement = "can_reverse_tax_settlement" in value;
  const canReverseTaxSettlement = hasCanReverseTaxSettlement
    ? boolVal(value.can_reverse_tax_settlement)
    : undefined;
  const hasCanEditTax = "can_edit_tax" in value;
  const canEditTax = hasCanEditTax ? boolVal(value.can_edit_tax) : undefined;
  const vendorAdvanceSequence = posInt(value.vendor_advance_sequence);
  const cursorSequence = posInt(value.cursor_sequence);
  const documentNo =
    typeof value.document_no === "string" && DOCUMENT_NO_REGEX.test(value.document_no)
      ? value.document_no
      : null;
  const documentKind =
    typeof value.document_kind === "string" &&
    (VFIN_UI_DOCUMENT_KINDS as readonly string[]).includes(value.document_kind)
      ? (value.document_kind as VendorFinanceDocumentKind)
      : null;
  const documentTitleVi = nonEmptyStr(value.document_title_vi);
  const movementType =
    typeof value.movement_type === "string" &&
    (VFIN_UI_SHARED_ADVANCE_MOVEMENT_TYPES as readonly string[]).includes(value.movement_type)
      ? (value.movement_type as VendorFinanceSharedAdvanceMovementType)
      : null;
  const amountMinor = positiveMoneyStr(value.amount_minor);
  const balanceBeforeMinor = nonNegativeMoneyStr(value.balance_before_minor);
  const balanceDeltaMinor = signedMoneyStr(value.balance_delta_minor);
  const balanceAfterMinor = nonNegativeMoneyStr(value.balance_after_minor);
  const effectiveDate = dateStr(value.effective_date);
  const reason = nullableStr(value.reason);
  const projectEntryId = nullableUuidStr(value.project_entry_id);
  const projectId = nullableProjectIdStr(value.project_id);
  const projectDisplayNameSnapshot = nullableStr(value.project_display_name_snapshot);
  const accountantRef = nullableUuidStr(value.accountant_ref);
  const responsibleAccountantName = nullableStr(value.responsible_accountant_display_name);
  const contractType =
    value.contract_type === null
      ? null
      : (classifiedContractTypeVal(value.contract_type) ?? undefined);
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
    value.internal_disclaimer === VFIN_UI_INTERNAL_DISCLAIMER_VI
      ? VFIN_UI_INTERNAL_DISCLAIMER_VI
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
    vendor_id: vendorId,
    vendor_display_name_snapshot: vendorDisplayNameSnapshot,
    ...(hasPartnerName && partnerName ? { partner_display_name_snapshot: partnerName } : {}),
    vendor_active: vendorActive,
    ...(hasPartnerActive && partnerActive !== null && partnerActive !== undefined
      ? { partner_active: partnerActive }
      : {}),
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

export function parseVendorSharedAdvancesPageEnvelope(
  envelope: unknown,
): VendorFinanceSharedAdvanceMovementsPageResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
      [
        "authorization_date",
        "vendor_id",
        "shared_advance_balance_minor",
        "page_size",
        "has_more",
        "next_cursor",
        "movements",
      ],
      ["partner_kind", "partner_id", "tax_type"],
    ) ||
    !Array.isArray(data.movements)
  ) {
    return null;
  }

  const authorizationDate = dateStr(data.authorization_date);
  const hasPartnerKind = "partner_kind" in data;
  const partnerKind = hasPartnerKind ? partnerKindVal(data.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in data;
  const partnerId = hasPartnerId
    ? isCanonicalUiVendorId(data.partner_id)
      ? data.partner_id
      : null
    : undefined;
  const hasTaxType = "tax_type" in data;
  const taxType = hasTaxType ? nullableTaxTypeVal(data.tax_type) : undefined;
  const vendorId = isCanonicalUiVendorId(data.vendor_id) ? data.vendor_id : null;
  const sharedAdvanceBalance = nonNegativeMoneyStr(data.shared_advance_balance_minor);
  const pageSize = posInt(data.page_size);
  const hasMore = boolVal(data.has_more);
  const nextCursor =
    data.next_cursor === null
      ? null
      : typeof data.next_cursor === "string" && CURSOR_TOKEN_REGEX.test(data.next_cursor)
        ? data.next_cursor
        : undefined;

  if (
    authorizationDate === null ||
    (hasPartnerKind && partnerKind === null) ||
    (hasPartnerId && partnerId === null) ||
    (hasTaxType && taxType === undefined) ||
    vendorId === null ||
    sharedAdvanceBalance === null ||
    pageSize === null ||
    hasMore === null ||
    nextCursor === undefined ||
    (hasMore && nextCursor === null) ||
    (!hasMore && nextCursor !== null)
  ) {
    return null;
  }

  const movements: VendorFinanceSharedAdvanceMovementProjection[] = [];
  for (const item of data.movements) {
    const projected = parseSharedAdvanceMovementProjection(item);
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
    next_cursor: nextCursor,
    movements,
  };
}

export function shouldCommitSharedAdvanceLoadMore(params: {
  requestGeneration: number;
  currentGeneration: number;
  aborted: boolean;
  canViewSharedAdvance: boolean;
  requestVendorId: string;
  currentVendorId: string;
  responseVendorId: string;
}): boolean {
  if (params.aborted) return false;
  if (!params.canViewSharedAdvance) return false;
  if (params.requestGeneration !== params.currentGeneration) return false;
  if (params.requestVendorId !== params.currentVendorId) return false;
  if (params.responseVendorId !== params.requestVendorId) return false;
  return true;
}

export function mergeUniqueSharedAdvanceMovements(
  existing: readonly VendorFinanceSharedAdvanceMovementProjection[],
  incoming: readonly VendorFinanceSharedAdvanceMovementProjection[],
): VendorFinanceSharedAdvanceMovementProjection[] {
  const existingIds = new Set(existing.map((item) => item.movement_id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!existingIds.has(item.movement_id)) {
      existingIds.add(item.movement_id);
      merged.push(item);
    }
  }
  return merged;
}

export function parseFundSharedAdvanceEnvelope(
  envelope: unknown,
): VendorFinanceFundSharedAdvanceResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, ["movement", "shared_advance_balance_minor", "replayed"])
  ) {
    return null;
  }
  const movement = parseSharedAdvanceMovementProjection(data.movement);
  const balance = nonNegativeMoneyStr(data.shared_advance_balance_minor);
  const replayed = boolVal(data.replayed);
  if (!movement || balance === null || replayed === null) return null;
  return { movement, shared_advance_balance_minor: balance, replayed };
}

export function parseRecordVendorRefundEnvelope(
  envelope: unknown,
): VendorFinanceRecordVendorRefundResponse | null {
  return parseFundSharedAdvanceEnvelope(envelope);
}

export function parseApplySharedAdvanceOffsetEnvelope(
  envelope: unknown,
): VendorFinanceApplySharedAdvanceOffsetResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, [
      "movement",
      "entry",
      "shared_advance_balance_minor",
      "replayed",
    ])
  ) {
    return null;
  }
  const movement = parseSharedAdvanceMovementProjection(data.movement);
  const entry = parseEntryProjection(data.entry);
  const balance = nonNegativeMoneyStr(data.shared_advance_balance_minor);
  const replayed = boolVal(data.replayed);
  if (
    !movement ||
    !entry ||
    balance === null ||
    replayed === null ||
    movement.vendor_id !== entry.vendor_id ||
    movement.movement_type !== "PROJECT_OFFSET_APPLIED" ||
    entry.entry_type !== "ADVANCE_OFFSET_RECORDED" ||
    movement.project_entry_id !== entry.entry_id ||
    movement.amount_minor !== entry.amount_minor
  ) {
    return null;
  }
  return { movement, entry, shared_advance_balance_minor: balance, replayed };
}

export function parseRecordPaymentWithOffsetEnvelope(
  envelope: unknown,
): VendorFinanceRecordPaymentWithOffsetResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, [
      "payment_entry",
      "offset_entry",
      "movement",
      "shared_advance_balance_minor",
      "replayed",
    ])
  ) {
    return null;
  }
  const paymentEntry = parseEntryProjection(data.payment_entry);
  const offsetEntry = parseEntryProjection(data.offset_entry);
  const movement = parseSharedAdvanceMovementProjection(data.movement);
  const balance = nonNegativeMoneyStr(data.shared_advance_balance_minor);
  const replayed = boolVal(data.replayed);
  if (
    !paymentEntry ||
    !offsetEntry ||
    !movement ||
    balance === null ||
    replayed === null ||
    paymentEntry.vendor_id !== offsetEntry.vendor_id ||
    offsetEntry.vendor_id !== movement.vendor_id ||
    paymentEntry.entry_type !== "PAYMENT_RECORDED" ||
    offsetEntry.entry_type !== "ADVANCE_OFFSET_RECORDED" ||
    movement.movement_type !== "PROJECT_OFFSET_APPLIED" ||
    movement.project_entry_id !== offsetEntry.entry_id ||
    movement.amount_minor !== offsetEntry.amount_minor ||
    paymentEntry.project_id !== offsetEntry.project_id ||
    paymentEntry.contract_type !== offsetEntry.contract_type ||
    offsetEntry.balance_before_minor !== paymentEntry.balance_after_minor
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

export function parseReverseSharedAdvanceMovementEnvelope(
  envelope: unknown,
): VendorFinanceReverseSharedAdvanceMovementResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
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
  const revMov = parseSharedAdvanceMovementProjection(data.reversal_movement);
  const origMov = parseSharedAdvanceMovementProjection(data.reversed_movement);
  const sharedBalance = nonNegativeMoneyStr(data.shared_advance_balance_minor);
  const replayed = boolVal(data.replayed);
  if (
    !revMov ||
    !origMov ||
    sharedBalance === null ||
    replayed === null ||
    revMov.vendor_id !== origMov.vendor_id ||
    revMov.movement_type !== "REVERSAL" ||
    revMov.reverses_movement_id !== origMov.movement_id ||
    origMov.reversed_by_movement_id !== revMov.movement_id
  ) {
    return null;
  }

  const hasEntryFields = "reversal_entry" in data || "reversed_entry" in data;
  if (hasEntryFields) {
    const revEntry = parseEntryProjection(data.reversal_entry);
    const origEntry = parseEntryProjection(data.reversed_entry);
    if (
      !revEntry ||
      !origEntry ||
      revEntry.vendor_id !== revMov.vendor_id ||
      origEntry.vendor_id !== origMov.vendor_id ||
      revEntry.entry_type !== "REVERSAL" ||
      revEntry.reverses_entry_id !== origEntry.entry_id ||
      origEntry.reversed_by_entry_id !== revEntry.entry_id
    ) {
      return null;
    }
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

export function parseAccountingPeriodsEnvelope(
  envelope: unknown,
): FinanceListAccountingPeriodsResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
      ["authorization_date", "periods"],
      ["can_manage_periods"],
    ) ||
    !Array.isArray(data.periods)
  ) {
    return null;
  }
  const authorizationDate = dateStr(data.authorization_date);
  const hasCanManage = "can_manage_periods" in data;
  const canManage = hasCanManage ? boolVal(data.can_manage_periods) : undefined;
  if (authorizationDate === null || (hasCanManage && canManage === null)) {
    return null;
  }
  const periods: (FinanceAccountingPeriod | FinancePartnerSafeAccountingPeriod)[] = [];
  for (const item of data.periods) {
    const p = hasCanManage
      ? parseAccountingPeriodProjection(item)
      : parsePartnerSafePeriodProjection(item);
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

export function parseAccountingPeriodMutationEnvelope(
  envelope: unknown,
): FinanceAccountingPeriodMutationResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (!isRecord(data) || !exactKeys(data, ["period", "replayed"])) {
    return null;
  }
  const period = parseAccountingPeriodProjection(data.period);
  const replayed = boolVal(data.replayed);
  if (!period || replayed === null) {
    return null;
  }
  return { period, replayed };
}

export function parseAccountingPeriodDeleteEnvelope(
  envelope: unknown,
): FinanceAccountingPeriodDeleteResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, [
      "deleted_period_id",
      "deleted_period_code",
      "deleted_label",
      "replayed",
    ])
  ) {
    return null;
  }
  const deletedPeriodId = uuidStr(data.deleted_period_id);
  const deletedPeriodCode = nonEmptyStr(data.deleted_period_code);
  const deletedLabel = nonEmptyStr(data.deleted_label);
  const replayed = boolVal(data.replayed);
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

export function parseClassifySubLedgerEnvelope(
  envelope: unknown,
): VendorFinanceClassifySubLedgerResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (!isRecord(data) || !exactKeys(data, ["classification", "replayed"])) return null;
  const classification = parseSubLedgerClassificationProjection(data.classification);
  const replayed = boolVal(data.replayed);
  if (!classification || replayed === null) return null;
  return { classification, replayed };
}

export function parseUpdatePartnerTaxTypeEnvelope(
  envelope: unknown,
): VendorFinanceUpdatePartnerTaxTypeResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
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
  const authorizationDate = dateStr(data.authorization_date);
  const partnerKind = partnerKindVal(data.partner_kind);
  const partnerId = isCanonicalUiVendorId(data.partner_id) ? data.partner_id : null;
  const vendorId = isCanonicalUiVendorId(data.vendor_id) ? data.vendor_id : null;
  const displayName = nonEmptyStr(data.display_name);
  const active = boolVal(data.active);
  const previousTaxType = nullableTaxTypeVal(data.previous_tax_type);
  const taxType = nullableTaxTypeVal(data.tax_type);
  const hasPrevRate = "previous_default_tax_rate_bps" in data;
  const prevRate = hasPrevRate ? taxRateBpsVal(data.previous_default_tax_rate_bps) : undefined;
  const hasRate = "default_tax_rate_bps" in data;
  const rate = hasRate ? taxRateBpsVal(data.default_tax_rate_bps) : undefined;
  const changed = boolVal(data.changed);
  const replayed = boolVal(data.replayed);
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

export function parseVendorReconciliationsPageEnvelope(
  envelope: unknown,
): VendorFinanceReconciliationsPageResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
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
    !Array.isArray(data.reconciliations)
  ) {
    return null;
  }
  const authorizationDate = dateStr(data.authorization_date);
  const hasPartnerKind = "partner_kind" in data;
  const partnerKind = hasPartnerKind ? partnerKindVal(data.partner_kind) : undefined;
  const hasPartnerId = "partner_id" in data;
  const partnerId = hasPartnerId
    ? isCanonicalUiVendorId(data.partner_id)
      ? data.partner_id
      : null
    : undefined;
  const vendorId = isCanonicalUiVendorId(data.vendor_id) ? data.vendor_id : null;
  const page = posInt(data.page);
  const pageSize = posInt(data.page_size);
  const total = nonNegInt(data.total);
  const hasMore = boolVal(data.has_more);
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
  for (const item of data.reconciliations) {
    const projected = parseReconciliationProjection(item);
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

export function parseCreateReconciliationEnvelope(
  envelope: unknown,
): { reconciliation: VendorFinanceReconciliationProjection; replayed: boolean } | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (!isRecord(data) || !exactKeys(data, ["reconciliation", "replayed"])) return null;
  const reconciliation = parseReconciliationProjection(data.reconciliation);
  const replayed = boolVal(data.replayed);
  if (!reconciliation || replayed === null) return null;
  return { reconciliation, replayed };
}

const UI_MONTHLY_ROLLUP_TAX_KEYS = [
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

function parseUiOptionalMonthlyRollupTaxMetrics(
  raw: Record<string, unknown>,
): VendorFinanceMonthlyTaxRollupFields | null {
  const out: VendorFinanceMonthlyTaxRollupFields = {};
  for (const key of [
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

export function parseMonthlyReportEnvelope(
  envelope: unknown,
): VendorFinanceMonthlyReportResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !requiredAndOptionalKeysOnly(
      data,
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
        "period_tax_summaries",
        "project_summaries",
        "partner_summaries",
        "shared_advance_rows",
      ],
    ) ||
    !isRecord(data.allowed_actions) ||
    !requiredAndOptionalKeysOnly(
      data.allowed_actions,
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
    !isRecord(data.filters) ||
    !requiredAndOptionalKeysOnly(
      data.filters,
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
    !isRecord(data.totals) ||
    !requiredAndOptionalKeysOnly(
      data.totals,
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
        ...UI_MONTHLY_ROLLUP_TAX_KEYS,
      ],
    ) ||
    !Array.isArray(data.project_accountant_summaries) ||
    !Array.isArray(data.rows) ||
    !Array.isArray(data.legacy_unallocated_rows)
  ) {
    return null;
  }

  let periodWindow: FinanceResolvedPeriodWindow | undefined;
  if ("period" in data) {
    const parsedPeriod = parseResolvedPeriodWindowProjection(data.period);
    if (!parsedPeriod) return null;
    periodWindow = parsedPeriod;
  }

  const authorizationDate = dateStr(data.authorization_date);
  const visibilityScope = visibilityScopeVal(data.allowed_actions.visibility_scope);
  const canView = boolVal(data.allowed_actions.can_view);
  const canRecord = boolVal(data.allowed_actions.can_record);
  const canReconcile = boolVal(data.allowed_actions.can_reconcile);
  const canManage = boolVal(data.allowed_actions.can_manage_project_assignments);
  const hasCanManagePeriods = "can_manage_periods" in data.allowed_actions;
  const canManagePeriods = hasCanManagePeriods
    ? boolVal(data.allowed_actions.can_manage_periods)
    : undefined;
  const hasCanManageTaxType = "can_manage_partner_tax_type" in data.allowed_actions;
  const canManageTaxType = hasCanManageTaxType
    ? boolVal(data.allowed_actions.can_manage_partner_tax_type)
    : undefined;
  const canViewShared =
    "can_view_shared_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_view_shared_advance)
      : true;
  const canFund =
    "can_fund_vendor_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_fund_vendor_advance)
      : false;
  const canRefund =
    "can_record_vendor_refund" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_record_vendor_refund)
      : false;
  const canApply =
    "can_apply_vendor_advance" in data.allowed_actions
      ? boolVal(data.allowed_actions.can_apply_vendor_advance)
      : canRecord;
  const assignedCount =
    "active_assigned_project_count" in data.allowed_actions
      ? nonNegInt(data.allowed_actions.active_assigned_project_count)
      : undefined;

  let filterMonth: string | null | undefined;
  if (data.filters.month === null) {
    filterMonth = null;
  } else if (typeof data.filters.month === "string") {
    const monthCheck = validateUiCalendarMonth(data.filters.month);
    filterMonth = monthCheck.ok ? monthCheck.month : undefined;
  }
  const hasFilterPeriodId = "period_id" in data.filters;
  const filterPeriodId = hasFilterPeriodId
    ? nullableUuidStr(data.filters.period_id)
    : undefined;
  const hasFilterFromDate = "from_date" in data.filters;
  const filterFromDate = hasFilterFromDate ? nullableDateStr(data.filters.from_date) : undefined;
  const hasFilterToDate = "to_date" in data.filters;
  const filterToDate = hasFilterToDate ? nullableDateStr(data.filters.to_date) : undefined;
  const filterProjectId = nullableProjectIdStr(data.filters.project_id);
  const filterAccountantRef = nullableUuidStr(data.filters.accountant_ref);
  const filterVendorId =
    data.filters.vendor_id === null
      ? null
      : isCanonicalUiVendorId(data.filters.vendor_id)
        ? data.filters.vendor_id
        : undefined;
  const hasFilterPartnerId = "partner_id" in data.filters;
  const filterPartnerId = hasFilterPartnerId
    ? data.filters.partner_id === null
      ? null
      : isCanonicalUiVendorId(data.filters.partner_id)
        ? data.filters.partner_id
        : undefined
    : undefined;
  const hasFilterPartnerKind = "partner_kind" in data.filters;
  const filterPartnerKind = hasFilterPartnerKind
    ? partnerKindFilterVal(data.filters.partner_kind)
    : undefined;
  const hasFilterTaxType = "tax_type" in data.filters;
  const filterTaxType = hasFilterTaxType ? taxTypeFilterVal(data.filters.tax_type) : undefined;
  const hasFilterPeriodMode = "period_mode" in data.filters;
  const filterPeriodMode = hasFilterPeriodMode
    ? data.filters.period_mode === "period" ||
      data.filters.period_mode === "month" ||
      data.filters.period_mode === "custom" ||
      data.filters.period_mode === "all"
      ? data.filters.period_mode
      : null
    : undefined;
  const hasFilterTaxStatus = "tax_status" in data.filters;
  const filterTaxStatus = hasFilterTaxStatus
    ? monthlyTaxStatusFilterVal(data.filters.tax_status)
    : undefined;
  const filterContractType = data.filters.contract_type;
  const hasFilterGroupBy = "group_by" in data.filters;
  const filterGroupBy = hasFilterGroupBy ? groupByVal(data.filters.group_by) : undefined;

  const t = data.totals;
  const bookCount = nonNegInt(t.project_accountant_book_count);
  const subLedgerCount = nonNegInt(t.sub_ledger_count);
  const obligations = nonNegativeMoneyStr(t.obligations_in_month_minor);
  const paid = nonNegativeMoneyStr(t.paid_in_month_minor);
  const advanced = nonNegativeMoneyStr(t.advanced_in_month_minor);
  const advanceOffset =
    "advance_offset_in_month_minor" in t
      ? nonNegativeMoneyStr(t.advance_offset_in_month_minor)
      : "0";
  const paidAndAdvanced = nonNegativeMoneyStr(t.paid_and_advanced_in_month_minor);
  const closingPayable = nonNegativeMoneyStr(t.closing_payable_minor);
  const closingAdvance = nonNegativeMoneyStr(t.closing_advance_minor);
  const hasTotalsOverPay = "overdue_payable_minor" in t;
  const totalsOverPay = hasTotalsOverPay
    ? nonNegativeMoneyStr(t.overdue_payable_minor)
    : undefined;
  const hasTotalsOverCount = "overdue_entry_count" in t;
  const totalsOverCount = hasTotalsOverCount ? nonNegInt(t.overdue_entry_count) : undefined;
  const hasTotalsSharedClose = "shared_advance_closing_minor" in t;
  const totalsSharedClose = hasTotalsSharedClose
    ? nonNegativeMoneyStr(t.shared_advance_closing_minor)
    : undefined;
  const totalsTaxMetrics = parseUiOptionalMonthlyRollupTaxMetrics(t);
  if (totalsTaxMetrics === null) return null;

  if (
    authorizationDate === null ||
    visibilityScope === null ||
    canView !== true ||
    canRecord === null ||
    canReconcile === null ||
    canManage === null ||
    (hasCanManagePeriods && canManagePeriods === null) ||
    (hasCanManageTaxType && canManageTaxType === null) ||
    canViewShared === null ||
    canFund === null ||
    canRefund === null ||
    canApply === null ||
    assignedCount === null ||
    filterMonth === undefined ||
    (hasFilterPeriodMode && filterPeriodMode === null) ||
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
    (filterContractType !== "all" &&
      filterContractType !== "SEASONAL" &&
      filterContractType !== "OFFICIAL" &&
      filterContractType !== "UNCLASSIFIED") ||
    (hasFilterGroupBy && filterGroupBy === null) ||
    t.project_revenue_status !== "MISSING_CANONICAL_SOURCE" ||
    t.project_revenue_minor !== null ||
    bookCount === null ||
    subLedgerCount === null ||
    obligations === null ||
    paid === null ||
    advanced === null ||
    advanceOffset === null ||
    paidAndAdvanced === null ||
    closingPayable === null ||
    closingAdvance === null ||
    (hasTotalsOverPay && totalsOverPay === null) ||
    (hasTotalsOverCount && totalsOverCount === null) ||
    (hasTotalsSharedClose && totalsSharedClose === null)
  ) {
    return null;
  }

  const summaries: VendorFinanceMonthlyReportAccountantSummary[] = [];
  for (const rawSum of data.project_accountant_summaries) {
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
          ...UI_MONTHLY_ROLLUP_TAX_KEYS,
        ],
      )
    ) {
      return null;
    }
    const sumTaxMetrics = parseUiOptionalMonthlyRollupTaxMetrics(rawSum);
    if (sumTaxMetrics === null) return null;
    const pId = projectIdStr(rawSum.project_id);
    const pName = nonEmptyStr(rawSum.project_display_name);
    const pActive = boolVal(rawSum.project_active);
    const aRef = uuidStr(rawSum.accountant_ref);
    const aName = nonEmptyStr(rawSum.responsible_accountant_display_name);
    const cType = contractTypeVal(rawSum.contract_type);
    const isAssigned = boolVal(rawSum.is_currently_assigned);
    const vCount = nonNegInt(rawSum.vendor_count);
    const hasSumPartnerCount = "partner_count" in rawSum;
    const sumPartnerCount = hasSumPartnerCount ? nonNegInt(rawSum.partner_count) : undefined;
    const sObl = nonNegativeMoneyStr(rawSum.obligations_in_month_minor);
    const sPaid = nonNegativeMoneyStr(rawSum.paid_in_month_minor);
    const sAdv = nonNegativeMoneyStr(rawSum.advanced_in_month_minor);
    const sAdvOffset =
      "advance_offset_in_month_minor" in rawSum
        ? nonNegativeMoneyStr(rawSum.advance_offset_in_month_minor)
        : "0";
    const sPaidAdv = nonNegativeMoneyStr(rawSum.paid_and_advanced_in_month_minor);
    const sClosePay = nonNegativeMoneyStr(rawSum.closing_payable_minor);
    const sCloseAdv = nonNegativeMoneyStr(rawSum.closing_advance_minor);
    const hasSumOverPay = "overdue_payable_minor" in rawSum;
    const sOverPay = hasSumOverPay ? nonNegativeMoneyStr(rawSum.overdue_payable_minor) : undefined;
    const hasSumOverCount = "overdue_entry_count" in rawSum;
    const sOverCount = hasSumOverCount ? nonNegInt(rawSum.overdue_entry_count) : undefined;
    const sInMonthCount = nonNegInt(rawSum.in_month_entry_count);

    if (
      pId === null ||
      pName === null ||
      pActive === null ||
      aRef === null ||
      aName === null ||
      cType === null ||
      isAssigned === null ||
      rawSum.project_revenue_status !== "MISSING_CANONICAL_SOURCE" ||
      rawSum.project_revenue_minor !== null ||
      vCount === null ||
      (hasSumPartnerCount && sumPartnerCount === null) ||
      sObl === null ||
      sPaid === null ||
      sAdv === null ||
      sAdvOffset === null ||
      sPaidAdv === null ||
      sClosePay === null ||
      sCloseAdv === null ||
      (hasSumOverPay && sOverPay === null) ||
      (hasSumOverCount && sOverCount === null) ||
      sInMonthCount === null
    ) {
      return null;
    }
    summaries.push({
      project_id: pId,
      project_display_name: pName,
      project_active: pActive,
      accountant_ref: aRef,
      responsible_accountant_display_name: aName,
      contract_type: cType,
      is_currently_assigned: isAssigned,
      project_revenue_status: "MISSING_CANONICAL_SOURCE",
      project_revenue_minor: null,
      vendor_count: vCount,
      ...(hasSumPartnerCount && sumPartnerCount !== null && sumPartnerCount !== undefined
        ? { partner_count: sumPartnerCount }
        : {}),
      obligations_in_month_minor: sObl,
      paid_in_month_minor: sPaid,
      advanced_in_month_minor: sAdv,
      advance_offset_in_month_minor: sAdvOffset,
      paid_and_advanced_in_month_minor: sPaidAdv,
      closing_payable_minor: sClosePay,
      closing_advance_minor: sCloseAdv,
      ...(hasSumOverPay && sOverPay !== null && sOverPay !== undefined
        ? { overdue_payable_minor: sOverPay }
        : {}),
      ...(hasSumOverCount && sOverCount !== null && sOverCount !== undefined
        ? { overdue_entry_count: sOverCount }
        : {}),
      ...sumTaxMetrics,
      in_month_entry_count: sInMonthCount,
    });
  }

  let periodTaxSummaries: VendorFinanceMonthlyPeriodTaxSummary[] | undefined;
  if ("period_tax_summaries" in data) {
    if (!Array.isArray(data.period_tax_summaries)) return null;
    periodTaxSummaries = [];
    for (const rawPerSum of data.period_tax_summaries) {
      if (
        !isRecord(rawPerSum) ||
        !exactKeys(rawPerSum, [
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
      const perKey = nonEmptyStr(rawPerSum.period_key);
      const perId = nullableUuidStr(rawPerSum.period_id);
      const perCode = nullableStr(rawPerSum.period_code);
      const perLabel = nonEmptyStr(rawPerSum.period_label);
      const perStart = dateStr(rawPerSum.start_date);
      const perEnd = dateStr(rawPerSum.end_date);
      const perBaseObl = signedMoneyStr(rawPerSum.base_obligations_minor);
      const perRemPay = nonNegativeMoneyStr(rawPerSum.remaining_payable_minor);
      const perTaxInc = signedMoneyStr(rawPerSum.tax_incurred_minor);
      const perVatInc = signedMoneyStr(rawPerSum.vat_tax_incurred_minor);
      const perTncnInc = signedMoneyStr(rawPerSum.tncn_tax_incurred_minor);
      const perTaxPaid = signedMoneyStr(rawPerSum.tax_paid_minor);
      const perVatPaid = signedMoneyStr(rawPerSum.vat_tax_paid_minor);
      const perTncnPaid = signedMoneyStr(rawPerSum.tncn_tax_paid_minor);
      const perUnpTax = nonNegativeMoneyStr(rawPerSum.unpaid_tax_minor);
      const perUnpVat = nonNegativeMoneyStr(rawPerSum.unpaid_vat_minor);
      const perUnpTncn = nonNegativeMoneyStr(rawPerSum.unpaid_tncn_minor);
      const perUnpCnt = nonNegInt(rawPerSum.unpaid_tax_entry_count);
      if (
        perKey === null ||
        perId === undefined ||
        perCode === undefined ||
        perLabel === null ||
        perStart === null ||
        perEnd === null ||
        perBaseObl === null ||
        perRemPay === null ||
        perTaxInc === null ||
        perVatInc === null ||
        perTncnInc === null ||
        perTaxPaid === null ||
        perVatPaid === null ||
        perTncnPaid === null ||
        perUnpTax === null ||
        perUnpVat === null ||
        perUnpTncn === null ||
        perUnpCnt === null
      ) {
        return null;
      }
      periodTaxSummaries.push({
        period_key: perKey,
        period_id: perId,
        period_code: perCode,
        period_label: perLabel,
        start_date: perStart,
        end_date: perEnd,
        base_obligations_minor: perBaseObl,
        remaining_payable_minor: perRemPay,
        tax_incurred_minor: perTaxInc,
        vat_tax_incurred_minor: perVatInc,
        tncn_tax_incurred_minor: perTncnInc,
        tax_paid_minor: perTaxPaid,
        vat_tax_paid_minor: perVatPaid,
        tncn_tax_paid_minor: perTncnPaid,
        unpaid_tax_minor: perUnpTax,
        unpaid_vat_minor: perUnpVat,
        unpaid_tncn_minor: perUnpTncn,
        unpaid_tax_entry_count: perUnpCnt,
      });
    }
  }

  let projectSummaries: VendorFinanceMonthlyProjectSummary[] | undefined;
  if ("project_summaries" in data) {
    if (!Array.isArray(data.project_summaries)) return null;
    projectSummaries = [];
    for (const rawPs of data.project_summaries) {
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
          UI_MONTHLY_ROLLUP_TAX_KEYS,
        )
      ) {
        return null;
      }
      const psTaxMetrics = parseUiOptionalMonthlyRollupTaxMetrics(rawPs);
      if (psTaxMetrics === null) return null;
      const pId = projectIdStr(rawPs.project_id);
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
        ...psTaxMetrics,
        in_month_entry_count: pInMonth,
      });
    }
  }

  let partnerSummaries: VendorFinanceMonthlyPartnerSummary[] | undefined;
  if ("partner_summaries" in data) {
    if (!Array.isArray(data.partner_summaries)) return null;
    partnerSummaries = [];
    for (const rawPt of data.partner_summaries) {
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
          ["default_tax_rate_bps", ...UI_MONTHLY_ROLLUP_TAX_KEYS],
        )
      ) {
        return null;
      }
      const ptTaxMetrics = parseUiOptionalMonthlyRollupTaxMetrics(rawPt);
      if (ptTaxMetrics === null) return null;
      const ptKind = partnerKindVal(rawPt.partner_kind);
      const ptId = isCanonicalUiVendorId(rawPt.partner_id) ? rawPt.partner_id : null;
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
        ...ptTaxMetrics,
        in_month_entry_count: ptInMonth,
      });
    }
  }

  const rows: VendorFinanceMonthlyReportRow[] = [];
  for (const rawRow of data.rows) {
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
          "is_currently_assigned",
          "vendor_id",
          "vendor_display_name",
          "vendor_active",
          "contract_type",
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
          ...UI_MONTHLY_ROLLUP_TAX_KEYS,
        ],
      )
    ) {
      return null;
    }
    const rowTaxMetrics = parseUiOptionalMonthlyRollupTaxMetrics(rawRow);
    if (rowTaxMetrics === null) return null;
    const hasRowRate = "default_tax_rate_bps" in rawRow;
    const rRate = hasRowRate ? taxRateBpsVal(rawRow.default_tax_rate_bps) : undefined;
    if (hasRowRate && rRate === null) {
      return null;
    }
    const hasRowKind = "partner_kind" in rawRow;
    const rKind = hasRowKind ? partnerKindVal(rawRow.partner_kind) : undefined;
    const hasRowPid = "partner_id" in rawRow;
    const rPid = hasRowPid
      ? isCanonicalUiVendorId(rawRow.partner_id)
        ? rawRow.partner_id
        : null
      : undefined;
    const hasRowPname = "partner_display_name" in rawRow;
    const rPname = hasRowPname ? nonEmptyStr(rawRow.partner_display_name) : undefined;
    const hasRowPactive = "partner_active" in rawRow;
    const rPactive = hasRowPactive ? boolVal(rawRow.partner_active) : undefined;
    const hasRowTax = "tax_type" in rawRow;
    const rTax = hasRowTax ? nullableTaxTypeVal(rawRow.tax_type) : undefined;
    const pId = projectIdStr(rawRow.project_id);
    const pName = nonEmptyStr(rawRow.project_display_name);
    const pActive = boolVal(rawRow.project_active);
    const aRef = uuidStr(rawRow.accountant_ref);
    const aName = nonEmptyStr(rawRow.responsible_accountant_display_name);
    const isAssigned = boolVal(rawRow.is_currently_assigned);
    const vId = isCanonicalUiVendorId(rawRow.vendor_id) ? rawRow.vendor_id : null;
    const vName = nonEmptyStr(rawRow.vendor_display_name);
    const vActive = boolVal(rawRow.vendor_active);
    const cType = contractTypeVal(rawRow.contract_type);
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
    const rObl = nonNegativeMoneyStr(rawRow.obligations_in_month_minor);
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
    const closePay = nonNegativeMoneyStr(rawRow.closing_payable_minor);
    const closeAdv = nonNegativeMoneyStr(rawRow.closing_advance_minor);
    const hasRowOverPay = "overdue_payable_minor" in rawRow;
    const rOverPay = hasRowOverPay ? nonNegativeMoneyStr(rawRow.overdue_payable_minor) : undefined;
    const hasRowOverCount = "overdue_entry_count" in rawRow;
    const rOverCount = hasRowOverCount ? nonNegInt(rawRow.overdue_entry_count) : undefined;
    const currBal = signedMoneyStr(rawRow.current_balance_minor);
    const inMonthCount = nonNegInt(rawRow.in_month_entry_count);
    const totalCount = nonNegInt(rawRow.total_entry_count);

    if (
      (hasRowKind && rKind === null) ||
      (hasRowPid && rPid === null) ||
      (hasRowPname && rPname === null) ||
      (hasRowPactive && rPactive === null) ||
      (hasRowTax && rTax === undefined) ||
      pId === null ||
      pName === null ||
      pActive === null ||
      aRef === null ||
      aName === null ||
      isAssigned === null ||
      vId === null ||
      vName === null ||
      vActive === null ||
      cType === null ||
      rawRow.project_revenue_status !== "MISSING_CANONICAL_SOURCE" ||
      rawRow.project_revenue_minor !== null ||
      balBefore === null ||
      openPay === null ||
      openAdv === null ||
      (hasOpenNetPay && rOpenNetPay === null) ||
      (hasOpenNetAdv && rOpenNetAdv === null) ||
      rObl === null ||
      rPaid === null ||
      rAdv === null ||
      rAdvOffset === null ||
      rPaidAdv === null ||
      netChange === null ||
      closingBal === null ||
      closingDir === null ||
      closePay === null ||
      closeAdv === null ||
      (hasRowOverPay && rOverPay === null) ||
      (hasRowOverCount && rOverCount === null) ||
      currBal === null ||
      inMonthCount === null ||
      totalCount === null
    ) {
      return null;
    }

    if (BigInt(balBefore) + BigInt(netChange) !== BigInt(closingBal)) {
      return null;
    }

    rows.push({
      project_id: pId,
      project_display_name: pName,
      project_active: pActive,
      accountant_ref: aRef,
      responsible_accountant_display_name: aName,
      is_currently_assigned: isAssigned,
      ...(hasRowKind && rKind ? { partner_kind: rKind } : {}),
      ...(hasRowPid && rPid ? { partner_id: rPid } : {}),
      vendor_id: vId,
      vendor_display_name: vName,
      ...(hasRowPname && rPname ? { partner_display_name: rPname } : {}),
      vendor_active: vActive,
      ...(hasRowPactive && rPactive !== null && rPactive !== undefined
        ? { partner_active: rPactive }
        : {}),
      ...(hasRowTax && rTax !== undefined ? { tax_type: rTax } : {}),
      ...(hasRowRate && rRate !== null && rRate !== undefined
        ? { default_tax_rate_bps: rRate }
        : {}),
      contract_type: cType,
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
      obligations_in_month_minor: rObl,
      paid_in_month_minor: rPaid,
      advanced_in_month_minor: rAdv,
      advance_offset_in_month_minor: rAdvOffset,
      paid_and_advanced_in_month_minor: rPaidAdv,
      net_change_in_month_minor: netChange,
      closing_balance_minor: closingBal,
      closing_direction: closingDir,
      closing_payable_minor: closePay,
      closing_advance_minor: closeAdv,
      ...(hasRowOverPay && rOverPay !== null && rOverPay !== undefined
        ? { overdue_payable_minor: rOverPay }
        : {}),
      ...(hasRowOverCount && rOverCount !== null && rOverCount !== undefined
        ? { overdue_entry_count: rOverCount }
        : {}),
      ...rowTaxMetrics,
      current_balance_minor: currBal,
      in_month_entry_count: inMonthCount,
      total_entry_count: totalCount,
    });
  }

  const legacyRows: VendorFinanceMonthlyLegacyRow[] = [];
  for (const rawLeg of data.legacy_unallocated_rows) {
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
    const legTaxMetrics = parseUiOptionalMonthlyRollupTaxMetrics(rawLeg);
    if (legTaxMetrics === null) return null;
    const hasLegKind = "partner_kind" in rawLeg;
    const legKind = hasLegKind ? partnerKindVal(rawLeg.partner_kind) : undefined;
    const hasLegPid = "partner_id" in rawLeg;
    const legPid = hasLegPid
      ? isCanonicalUiVendorId(rawLeg.partner_id)
        ? rawLeg.partner_id
        : null
      : undefined;
    const vId = isCanonicalUiVendorId(rawLeg.vendor_id) ? rawLeg.vendor_id : null;
    const vName = nonEmptyStr(rawLeg.vendor_display_name);
    const hasLegPname = "partner_display_name" in rawLeg;
    const legPname = hasLegPname ? nonEmptyStr(rawLeg.partner_display_name) : undefined;
    const vActive = boolVal(rawLeg.vendor_active);
    const hasLegPactive = "partner_active" in rawLeg;
    const legPactive = hasLegPactive ? boolVal(rawLeg.partner_active) : undefined;
    const hasLegTax = "tax_type" in rawLeg;
    const legTax = hasLegTax ? nullableTaxTypeVal(rawLeg.tax_type) : undefined;
    const balBefore = signedMoneyStr(rawLeg.balance_before_month_minor);
    const lObl = nonNegativeMoneyStr(rawLeg.obligations_in_month_minor);
    const lPaidAdv = nonNegativeMoneyStr(rawLeg.paid_and_advanced_in_month_minor);
    const closeBal = signedMoneyStr(rawLeg.closing_balance_minor);
    const closeDir = balanceDirectionVal(rawLeg.closing_direction);
    const hasLegOverPay = "overdue_payable_minor" in rawLeg;
    const legOverPay = hasLegOverPay
      ? nonNegativeMoneyStr(rawLeg.overdue_payable_minor)
      : undefined;
    const hasLegOverCount = "overdue_entry_count" in rawLeg;
    const legOverCount = hasLegOverCount ? nonNegInt(rawLeg.overdue_entry_count) : undefined;
    const inMonthCount = nonNegInt(rawLeg.in_month_entry_count);

    if (
      (hasLegKind && legKind === null) ||
      (hasLegPid && legPid === null) ||
      vId === null ||
      vName === null ||
      (hasLegPname && legPname === null) ||
      vActive === null ||
      (hasLegPactive && legPactive === null) ||
      (hasLegTax && legTax === undefined) ||
      balBefore === null ||
      lObl === null ||
      lPaidAdv === null ||
      closeBal === null ||
      closeDir === null ||
      (hasLegOverPay && legOverPay === null) ||
      (hasLegOverCount && legOverCount === null) ||
      inMonthCount === null
    ) {
      return null;
    }

    legacyRows.push({
      ...(hasLegKind && legKind ? { partner_kind: legKind } : {}),
      ...(hasLegPid && legPid ? { partner_id: legPid } : {}),
      vendor_id: vId,
      vendor_display_name: vName,
      ...(hasLegPname && legPname ? { partner_display_name: legPname } : {}),
      vendor_active: vActive,
      ...(hasLegPactive && legPactive !== null && legPactive !== undefined
        ? { partner_active: legPactive }
        : {}),
      ...(hasLegTax && legTax !== undefined ? { tax_type: legTax } : {}),
      balance_before_month_minor: balBefore,
      obligations_in_month_minor: lObl,
      paid_and_advanced_in_month_minor: lPaidAdv,
      closing_balance_minor: closeBal,
      closing_direction: closeDir,
      ...(hasLegOverPay && legOverPay !== null && legOverPay !== undefined
        ? { overdue_payable_minor: legOverPay }
        : {}),
      ...(hasLegOverCount && legOverCount !== null && legOverCount !== undefined
        ? { overdue_entry_count: legOverCount }
        : {}),
      ...legTaxMetrics,
      in_month_entry_count: inMonthCount,
    });
  }

  let sharedAdvanceRows: VendorFinanceMonthlySharedAdvanceRow[] | undefined;
  if ("shared_advance_rows" in data) {
    if (!Array.isArray(data.shared_advance_rows)) return null;
    sharedAdvanceRows = [];
    for (const rawSa of data.shared_advance_rows) {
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
      const saId = isCanonicalUiVendorId(rawSa.partner_id) ? rawSa.partner_id : null;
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
      visibility_scope: visibilityScope,
      can_view: true,
      can_record: canRecord,
      can_reconcile: canReconcile,
      can_manage_project_assignments: canManage,
      ...(hasCanManagePeriods && canManagePeriods !== null && canManagePeriods !== undefined
        ? { can_manage_periods: canManagePeriods }
        : {}),
      ...(hasCanManageTaxType && canManageTaxType !== null && canManageTaxType !== undefined
        ? { can_manage_partner_tax_type: canManageTaxType }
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
      obligations_in_month_minor: obligations,
      paid_in_month_minor: paid,
      advanced_in_month_minor: advanced,
      advance_offset_in_month_minor: advanceOffset,
      paid_and_advanced_in_month_minor: paidAndAdvanced,
      closing_payable_minor: closingPayable,
      closing_advance_minor: closingAdvance,
      ...(hasTotalsOverPay && totalsOverPay !== null && totalsOverPay !== undefined
        ? { overdue_payable_minor: totalsOverPay }
        : {}),
      ...(hasTotalsOverCount && totalsOverCount !== null && totalsOverCount !== undefined
        ? { overdue_entry_count: totalsOverCount }
        : {}),
      ...(hasTotalsSharedClose && totalsSharedClose !== null && totalsSharedClose !== undefined
        ? { shared_advance_closing_minor: totalsSharedClose }
        : {}),
      ...totalsTaxMetrics,
    },
    ...(periodTaxSummaries !== undefined ? { period_tax_summaries: periodTaxSummaries } : {}),
    project_accountant_summaries: summaries,
    ...(projectSummaries !== undefined ? { project_summaries: projectSummaries } : {}),
    ...(partnerSummaries !== undefined ? { partner_summaries: partnerSummaries } : {}),
    rows,
    legacy_unallocated_rows: legacyRows,
    ...(sharedAdvanceRows !== undefined ? { shared_advance_rows: sharedAdvanceRows } : {}),
  };
}

function adminGrantStateVal(value: unknown): VendorFinanceAdminGrantState | null {
  return value === "ACTIVE" ||
    value === "SCHEDULED" ||
    value === "ENDED" ||
    value === "CANCELLED"
    ? value
    : null;
}

function parseProjectAccountantAssignmentItem(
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
  const projectId = projectIdStr(value.project_id);
  const version = posInt(value.version);
  const accountant = parseAccountSummaryProjection(value.accountant);
  const inDept = boolVal(value.accountant_in_accounting_department);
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
    inDept === null ||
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
    accountant_in_accounting_department: inDept,
    valid_from: validFrom,
    valid_to: validTo,
    state,
    assign_reason: assignReason,
    end_reason: endReason,
    created_at: createdAt,
  };
}

export function parseAdminProjectAccountantsEnvelope(
  envelope: unknown,
): VendorFinanceListProjectAccountantsAdminResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, [
      "authorization_date",
      "eligible_accountants",
      "page",
      "page_size",
      "total",
      "has_more",
      "projects",
    ]) ||
    !Array.isArray(data.eligible_accountants) ||
    !Array.isArray(data.projects)
  ) {
    return null;
  }

  const authorizationDate = dateStr(data.authorization_date);
  const page = posInt(data.page);
  const pageSize = posInt(data.page_size);
  const total = nonNegInt(data.total);
  const hasMore = boolVal(data.has_more);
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
  for (const rawAcc of data.eligible_accountants) {
    const acc = parseAccountSummaryProjection(rawAcc);
    if (!acc) return null;
    eligibleAccountants.push(acc);
  }

  const projects: VendorFinanceProjectAccountantsAdminProject[] = [];
  for (const rawProj of data.projects) {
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
    const projectId = projectIdStr(rawProj.project_id);
    const displayName = nonEmptyStr(rawProj.display_name);
    const active = boolVal(rawProj.active);
    const nextVersion = posInt(rawProj.next_version);
    const transactedCount = nonNegInt(rawProj.transacted_vendor_count);
    const currentAssignment =
      rawProj.current_assignment === null
        ? null
        : parseProjectAccountantAssignmentItem(rawProj.current_assignment);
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
    for (const rawAsgn of rawProj.assignments) {
      const asgn = parseProjectAccountantAssignmentItem(rawAsgn);
      if (!asgn || asgn.project_id !== projectId) return null;
      assignments.push(asgn);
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

export function parseAssignProjectAccountantEnvelope(
  envelope: unknown,
): VendorFinanceAssignProjectAccountantResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, ["assignment_id", "project_id", "version", "replayed"])
  ) {
    return null;
  }
  const assignmentId = uuidStr(data.assignment_id);
  const projectId = projectIdStr(data.project_id);
  const version = posInt(data.version);
  const replayed = boolVal(data.replayed);
  if (assignmentId === null || projectId === null || version === null || replayed === null) {
    return null;
  }
  return {
    assignment_id: assignmentId,
    project_id: projectId,
    version,
    replayed,
  };
}

export function parseEndProjectAccountantEnvelope(
  envelope: unknown,
): VendorFinanceEndProjectAccountantResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, ["assignment_id", "project_id", "valid_to", "replayed"])
  ) {
    return null;
  }
  const assignmentId = uuidStr(data.assignment_id);
  const projectId = projectIdStr(data.project_id);
  const validTo = dateStr(data.valid_to);
  const replayed = boolVal(data.replayed);
  if (assignmentId === null || projectId === null || validTo === null || replayed === null) {
    return null;
  }
  return {
    assignment_id: assignmentId,
    project_id: projectId,
    valid_to: validTo,
    replayed,
  };
}

export function parseAdminGlobalRolesEnvelope(
  envelope: unknown,
): VendorFinanceListGlobalRolesAdminResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, [
      "authorization_date",
      "page",
      "page_size",
      "total",
      "has_more",
      "roles",
      "candidates",
    ]) ||
    !Array.isArray(data.roles) ||
    !Array.isArray(data.candidates)
  ) {
    return null;
  }

  const authorizationDate = dateStr(data.authorization_date);
  const page = posInt(data.page);
  const pageSize = posInt(data.page_size);
  const total = nonNegInt(data.total);
  const hasMore = boolVal(data.has_more);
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
  for (const rawRole of data.roles) {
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
    const account = parseAccountSummaryProjection(rawRole.account);
    const roleCode =
      typeof rawRole.role_code === "string" &&
      (VFIN_UI_GLOBAL_ROLE_CODES as readonly string[]).includes(rawRole.role_code)
        ? (rawRole.role_code as VendorFinanceGlobalRoleCode)
        : null;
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
  for (const rawCand of data.candidates) {
    if (
      !isRecord(rawCand) ||
      !exactKeys(rawCand, ["account", "next_version", "has_open_role"])
    ) {
      return null;
    }
    const account = parseAccountSummaryProjection(rawCand.account);
    const nextVersion = posInt(rawCand.next_version);
    const hasOpenRole = boolVal(rawCand.has_open_role);
    if (account === null || nextVersion === null || hasOpenRole === null) {
      return null;
    }
    candidates.push({
      account,
      next_version: nextVersion,
      has_open_role: hasOpenRole,
    });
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

export function parseAssignGlobalRoleEnvelope(
  envelope: unknown,
): VendorFinanceAssignGlobalRoleResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, ["role_grant_id", "account_ref", "role_code", "version", "replayed"])
  ) {
    return null;
  }
  const roleGrantId = uuidStr(data.role_grant_id);
  const accountRef = uuidStr(data.account_ref);
  const roleCode =
    typeof data.role_code === "string" &&
    (VFIN_UI_GLOBAL_ROLE_CODES as readonly string[]).includes(data.role_code)
      ? (data.role_code as VendorFinanceGlobalRoleCode)
      : null;
  const version = posInt(data.version);
  const replayed = boolVal(data.replayed);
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

export function parseEndGlobalRoleEnvelope(
  envelope: unknown,
): VendorFinanceEndGlobalRoleResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, ["role_grant_id", "account_ref", "valid_to", "replayed"])
  ) {
    return null;
  }
  const roleGrantId = uuidStr(data.role_grant_id);
  const accountRef = uuidStr(data.account_ref);
  const validTo = dateStr(data.valid_to);
  const replayed = boolVal(data.replayed);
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

export function parseEvidenceReserveEnvelope(
  envelope: unknown,
): VendorFinanceEvidenceReserveResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, [
      "evidence_id",
      "target_kind",
      "target_id",
      "mime_type",
      "size_bytes",
      "checksum_sha256",
      "upload",
      "replayed",
    ]) ||
    !isRecord(data.upload) ||
    !exactKeys(data.upload, ["method", "url", "expires_at", "headers"]) ||
    !isRecord(data.upload.headers)
  ) {
    return null;
  }

  const evidenceId = uuidStr(data.evidence_id);
  const targetKind =
    data.target_kind === "ENTRY" || data.target_kind === "RECONCILIATION"
      ? data.target_kind
      : null;
  const targetId = uuidStr(data.target_id);
  const mimeType =
    data.mime_type === "image/jpeg" || data.mime_type === "image/png" ? data.mime_type : null;
  const sizeBytes = posInt(data.size_bytes);
  const checksum =
    typeof data.checksum_sha256 === "string" && SHA256_HEX_REGEX.test(data.checksum_sha256)
      ? data.checksum_sha256.toLowerCase()
      : null;
  const replayed = boolVal(data.replayed);
  const uploadUrl = isHttpsPresignedUrl(data.upload.url) ? data.upload.url : null;
  const expiresAt = nonEmptyStr(data.upload.expires_at);

  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(data.upload.headers)) {
    if (typeof v !== "string" || k.trim().length === 0) {
      return null;
    }
    headers[k] = v;
  }

  if (
    evidenceId === null ||
    targetKind === null ||
    targetId === null ||
    mimeType === null ||
    sizeBytes === null ||
    sizeBytes > VFIN_UI_EVIDENCE_MAX_BYTES ||
    checksum === null ||
    replayed === null ||
    data.upload.method !== "PUT" ||
    uploadUrl === null ||
    expiresAt === null
  ) {
    return null;
  }

  return {
    evidence_id: evidenceId,
    target_kind: targetKind,
    target_id: targetId,
    mime_type: mimeType,
    size_bytes: sizeBytes,
    checksum_sha256: checksum,
    upload: {
      method: "PUT",
      url: uploadUrl,
      expires_at: expiresAt,
      headers,
    },
    replayed,
  };
}

export function parseEvidenceFinalizeEnvelope(
  envelope: unknown,
): VendorFinanceEvidenceFinalizeResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, ["evidence", "replayed"]) ||
    !isRecord(data.evidence)
  ) {
    return null;
  }
  const ev = data.evidence;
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
    !isUuidString(ev.target_id)
  ) {
    return null;
  }
  const summary = parseEvidenceSummaryProjection({
    evidence_id: ev.evidence_id,
    status: ev.status,
    mime_type: ev.mime_type,
    size_bytes: ev.size_bytes,
    checksum_sha256: ev.checksum_sha256,
    finalized_at: ev.finalized_at,
  });
  const replayed = boolVal(data.replayed);
  if (!summary || replayed === null) return null;
  return {
    evidence: {
      ...summary,
      target_kind: ev.target_kind,
      target_id: ev.target_id.toLowerCase(),
    },
    replayed,
  };
}

export function parseEvidenceDownloadEnvelope(
  envelope: unknown,
): VendorFinanceEvidenceDownloadResponse | null {
  const data = unwrapOkDataEnvelope(envelope);
  if (
    !isRecord(data) ||
    !exactKeys(data, [
      "evidence_id",
      "target_kind",
      "target_id",
      "mime_type",
      "size_bytes",
      "checksum_sha256",
      "download",
    ]) ||
    !isRecord(data.download) ||
    !exactKeys(data.download, ["url", "expires_at"])
  ) {
    return null;
  }
  const evidenceId = uuidStr(data.evidence_id);
  const targetKind =
    data.target_kind === "ENTRY" || data.target_kind === "RECONCILIATION"
      ? data.target_kind
      : null;
  const targetId = uuidStr(data.target_id);
  const mimeType =
    data.mime_type === "image/jpeg" || data.mime_type === "image/png" ? data.mime_type : null;
  const sizeBytes = posInt(data.size_bytes);
  const checksum =
    typeof data.checksum_sha256 === "string" && SHA256_HEX_REGEX.test(data.checksum_sha256)
      ? data.checksum_sha256.toLowerCase()
      : null;
  const downloadUrl = isHttpsPresignedUrl(data.download.url) ? data.download.url : null;
  const expiresAt = nonEmptyStr(data.download.expires_at);

  if (
    evidenceId === null ||
    targetKind === null ||
    targetId === null ||
    mimeType === null ||
    sizeBytes === null ||
    sizeBytes > VFIN_UI_EVIDENCE_MAX_BYTES ||
    checksum === null ||
    downloadUrl === null ||
    expiresAt === null
  ) {
    return null;
  }

  return {
    evidence_id: evidenceId,
    target_kind: targetKind,
    target_id: targetId,
    mime_type: mimeType,
    size_bytes: sizeBytes,
    checksum_sha256: checksum,
    download: {
      url: downloadUrl,
      expires_at: expiresAt,
    },
  };
}

// -----------------------------------------------------------------------------
// 6B. Browser XLSX Export Blob & Safe Filename Helpers
// -----------------------------------------------------------------------------
export const VENDOR_FINANCE_MIN_XLSX_ZIP_BYTES = 30;

const NON_XLSX_MIME_TYPES = new Set([
  "application/json",
  "application/problem+json",
  "text/plain",
  "text/html",
  "application/xhtml+xml",
  "application/xml",
  "text/xml",
]);

const ALLOWED_XLSX_MIME_TYPES = new Set([
  "",
  VENDOR_FINANCE_EXPORT_XLSX_MIME,
  "application/octet-stream",
]);

export function hasVendorFinanceXlsxZipSignature(headerBytes: ArrayBuffer | Uint8Array): boolean {
  const bytes = headerBytes instanceof Uint8Array ? headerBytes : new Uint8Array(headerBytes);
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

export async function isUsableVendorFinanceExportBlob(
  blob: Pick<Blob, "size" | "type" | "slice"> | null | undefined,
  contentTypeHeader?: string | null,
): Promise<boolean> {
  if (
    !blob ||
    typeof blob.size !== "number" ||
    !Number.isFinite(blob.size) ||
    blob.size < VENDOR_FINANCE_MIN_XLSX_ZIP_BYTES ||
    typeof blob.slice !== "function"
  ) {
    return false;
  }
  const headerMime = (contentTypeHeader ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
  const blobMime = (blob.type ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
  if (headerMime && (NON_XLSX_MIME_TYPES.has(headerMime) || !ALLOWED_XLSX_MIME_TYPES.has(headerMime))) {
    return false;
  }
  if (blobMime && (NON_XLSX_MIME_TYPES.has(blobMime) || !ALLOWED_XLSX_MIME_TYPES.has(blobMime))) {
    return false;
  }
  try {
    const headerSlice = blob.slice(0, 4);
    if (!headerSlice || typeof headerSlice.arrayBuffer !== "function") {
      return false;
    }
    const headerBuffer = await headerSlice.arrayBuffer();
    return hasVendorFinanceXlsxZipSignature(headerBuffer);
  } catch {
    return false;
  }
}

const XLSX_SAFE_FILENAME_REGEX = /^[A-Za-z0-9._-]+\.xlsx$/;

function extractSafeXlsxFilename(contentDisposition: string | null | undefined): string | null {
  const match = contentDisposition?.match(/filename="([^"]+)"/);
  const candidate = match?.[1] ?? "";
  if (XLSX_SAFE_FILENAME_REGEX.test(candidate) && !candidate.includes("..")) {
    return candidate;
  }
  return null;
}

export function resolveVendorFinanceExportFilename(
  contentDisposition: string | null | undefined,
  fallbackDate?: string | null,
): string {
  const extracted = extractSafeXlsxFilename(contentDisposition);
  if (extracted) {
    return extracted;
  }
  const safeDate =
    typeof fallbackDate === "string" && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(fallbackDate)
      ? fallbackDate
      : new Date().toISOString().slice(0, 10);
  return `danh-sach-vendor-cong-no-${safeDate}.xlsx`;
}

export function resolveVendorFinanceMonthlyReportExportFilename(
  contentDisposition: string | null | undefined,
  month?: string | null,
): string {
  const extracted = extractSafeXlsxFilename(contentDisposition);
  if (extracted) {
    return extracted;
  }
  const safeMonth =
    typeof month === "string" && CALENDAR_MONTH_REGEX.test(month)
      ? month
      : new Date().toISOString().slice(0, 7);
  return `bao-cao-cong-no-vendor-${safeMonth}.xlsx`;
}

// -----------------------------------------------------------------------------
// 7. Sanitized Vietnamese Error Classifier (Fail-Closed, Zero Raw Leaks)
// -----------------------------------------------------------------------------
export type ClassifiedVendorFinanceError = {
  code: string;
  message: string;
  shouldRotateIdempotencyKey: boolean;
  isWholeBatchRollback: boolean;
};

export function extractVendorFinanceErrorCode(payload: unknown): string | null {
  if (!isRecord(payload) || payload.ok !== false) return null;
  if (typeof payload.code === "string" && /^[A-Z0-9_]{3,80}$/.test(payload.code)) {
    return payload.code;
  }
  if (
    isRecord(payload.error) &&
    typeof payload.error.code === "string" &&
    /^[A-Z0-9_]{3,80}$/.test(payload.error.code)
  ) {
    return payload.error.code;
  }
  return null;
}

export function classifyVendorFinanceError(
  payload: unknown,
  httpStatus?: number,
): ClassifiedVendorFinanceError {
  const code = extractVendorFinanceErrorCode(payload) ?? "UNKNOWN_ERROR";

  switch (code as VendorFinanceErrorCode | "NOT_FOUND" | "UNKNOWN_ERROR") {
    case "UNAUTHENTICATED":
      return {
        code,
        message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "ACTOR_NOT_AVAILABLE":
      return {
        code,
        message: "Tài khoản hiện không khả dụng để thực hiện thao tác này.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "CSRF_ORIGIN_DENIED":
      return {
        code,
        message: "Yêu cầu bị từ chối do nguồn gửi không hợp lệ. Vui lòng tải lại trang.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_ACCESS_DENIED":
      return {
        code,
        message: "Bạn không có quyền truy cập phân hệ Tài chính Vendor.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_RECORD_DENIED":
      return {
        code,
        message:
          "Tài khoản của bạn không có quyền ghi nhận hoặc hoàn tác bút toán tài chính Vendor cho dự án này.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_RECONCILE_DENIED":
      return {
        code,
        message: "Tài khoản của bạn không có quyền lập kỳ đối soát công nợ trên sổ dự án này.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_ADMIN_DENIED":
      return {
        code,
        message: "Chỉ Quản trị viên toàn quyền (Full Admin) mới được quản lý phân công dự án và vai trò toàn cục.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_PROJECT_ACCESS_DENIED":
      return {
        code,
        message:
          "Bạn chỉ được xem hoặc thao tác trên sổ của các dự án do bạn trực tiếp phụ trách.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_PROJECT_INVALID":
    case "VENDOR_FINANCE_PROJECT_NOT_FOUND":
      return {
        code,
        message: "Không tìm thấy dự án hợp lệ trong danh mục chuẩn.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_PROJECT_INACTIVE":
      return {
        code,
        message: "Dự án đã ngừng hoạt động, không thể phân công mới hoặc khởi tạo công nợ đầu kỳ.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_PROJECT_UNASSIGNED":
      return {
        code,
        message:
          "Dự án này hiện chưa có kế toán phụ trách đang hiệu lực. Vui lòng liên hệ Full Admin phân công kế toán dự án trước khi ghi nhận.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_PROJECT_ACCOUNTANT_INACTIVE":
      return {
        code,
        message:
          "Kế toán phụ trách dự án hiện không còn hiệu lực tại Phòng Kế toán. Vui lòng liên hệ Full Admin bàn giao kế toán dự án.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_PROJECT_ALREADY_ASSIGNED":
    case "VENDOR_FINANCE_PROJECT_ASSIGNMENT_OVERLAP":
      return {
        code,
        message:
          "Dự án đã có kế toán phụ trách đang hiệu lực hoặc bị chồng lấn khoảng ngày hiệu lực. Mỗi dự án chỉ có một kế toán chính tại một thời điểm.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_SUBLEDGER_NOT_FOUND":
      return {
        code,
        message: "Không tìm thấy sổ chi tiết (Dự án × Kế toán phụ trách × Vendor × Loại hợp đồng) phù hợp.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_CONTRACT_TYPE_INVALID":
      return {
        code,
        message: "Vui lòng chọn loại hợp đồng hợp lệ (Thời vụ hoặc Chính thức).",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_CONTRACT_TYPE_ALREADY_CLASSIFIED":
      return {
        code,
        message:
          "Sổ dự án này đã được phân loại loại hợp đồng trước đó, không thể phân loại lại.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_CONTRACT_TYPE_TARGET_NOT_EMPTY":
      return {
        code,
        message:
          "Sổ đích thuộc loại hợp đồng đã chọn đã phát sinh bút toán hoặc đối soát riêng. Hệ thống chặn gộp tự động để tránh trộn số dư.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_ASSIGNMENT_INVALID":
    case "VENDOR_FINANCE_ASSIGNMENT_NOT_FOUND":
      return {
        code,
        message: "Thông tin phân công kế toán dự án không hợp lệ hoặc không tồn tại.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_ASSIGNMENT_VERSION_CONFLICT":
      return {
        code,
        message:
          "Phân công kế toán dự án vừa được cập nhật bởi thao tác khác. Vui lòng tải lại danh sách mới nhất trước khi thực hiện lại.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_GLOBAL_ROLE_INVALID":
    case "VENDOR_FINANCE_GLOBAL_ROLE_NOT_FOUND":
      return {
        code,
        message: "Thông tin vai trò toàn cục không hợp lệ hoặc không tồn tại.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_GLOBAL_ROLE_ALREADY_ASSIGNED":
    case "VENDOR_FINANCE_GLOBAL_ROLE_OVERLAP":
      return {
        code,
        message:
          "Tài khoản này đang có vai trò toàn cục hiệu lực hoặc bị trùng khoảng ngày hiệu lực.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_GLOBAL_ROLE_VERSION_CONFLICT":
      return {
        code,
        message:
          "Vai trò toàn cục của tài khoản này vừa thay đổi phiên bản. Vui lòng tải lại danh sách trước khi thử lại.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_ACCOUNT_NOT_ELIGIBLE":
      return {
        code,
        message:
          "Tài khoản được chọn không đủ điều kiện (phải đang kích hoạt; đối với kế toán dự án và kế toán cầm tiền phải là thành viên Phòng Kế toán đang hiệu lực).",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "IDEMPOTENCY_KEY_INVALID":
    case "IDEMPOTENCY_KEY_MISMATCH":
    case "VENDOR_FINANCE_IDEMPOTENCY_CONFLICT":
      return {
        code,
        message:
          "Mã chống gửi trùng đã được dùng cho một nội dung khác. Hệ thống đã tạo mã mới, vui lòng kiểm tra lại và gửi lại.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_VENDOR_NOT_FOUND":
    case "VENDOR_FINANCE_VENDOR_INVALID":
      return {
        code,
        message: "Không tìm thấy Vendor hợp lệ trong hệ thống.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN":
      return {
        code,
        message:
          "Vendor đã ngừng hoạt động: chỉ được ghi nhận bút toán tất toán hoặc điều chỉnh cho phép theo quy định.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_VENDOR_ALREADY_INITIALIZED":
      return {
        code,
        message:
          "Một hoặc nhiều Vendor trong lô đã phát sinh giao dịch hoặc đã khởi tạo đầu kỳ trước đó. Toàn bộ lô đầu kỳ đã được hủy nguyên vẹn (chưa ghi bất kỳ bút toán nào).",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_ENTRY_NOT_FOUND":
    case "VENDOR_FINANCE_ENTRY_INVALID":
    case "VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_NOT_FOUND":
    case "VENDOR_FINANCE_SHARED_ADVANCE_MOVEMENT_INVALID":
      return {
        code,
        message: "Không tìm thấy bút toán hoặc chứng từ yêu cầu.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_ENTRY_TYPE_INVALID":
      return {
        code,
        message: "Loại bút toán không hợp lệ đối với thao tác này.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_ENTRY_ALREADY_REVERSED":
    case "VENDOR_FINANCE_MOVEMENT_ALREADY_REVERSED":
      return {
        code,
        message: "Bút toán này đã được hoàn tác trước đó; mỗi bút toán chỉ được hoàn tác một lần.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE":
      return {
        code,
        message: "Số dư ứng dùng chung hiện tại của Vendor không đủ để thực hiện thao tác này.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE":
      return {
        code,
        message:
          "Số tiền khấu trừ ứng vượt quá công nợ phải trả hiện tại của sổ dự án và loại hợp đồng đã chọn.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED":
      return {
        code,
        message:
          "Số lượng dòng xuất Excel vượt giới hạn an toàn (10.000 dòng). Vui lòng thu hẹp bộ lọc trước khi xuất.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_RESET_EVIDENCE_NOT_CLEANED":
      return {
        code,
        message: "Cần dọn dẹp ảnh bằng chứng trên kho lưu trữ trước khi đặt lại dữ liệu giao dịch.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_CANNOT_REVERSE_REVERSAL":
      return {
        code,
        message: "Không thể hoàn tác một bút toán hoàn tác (REVERSAL).",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_AMOUNT_INVALID":
      return {
        code,
        message: "Số tiền không hợp lệ. Vui lòng nhập số nguyên VND đúng quy định.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_AMOUNT_OVERFLOW":
      return {
        code,
        message: "Số tiền hoặc tổng số dư vượt giới hạn an toàn của hệ thống.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_DATE_INVALID":
      return {
        code,
        message: "Ngày thực hiện giao dịch hoặc ngày chốt không hợp lệ.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_REASON_INVALID":
      return {
        code,
        message: "Lý do ghi nhận không hợp lệ hoặc vượt quá giới hạn ký tự.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_OPENING_BATCH_INVALID":
      return {
        code,
        message:
          "Dữ liệu lô khởi tạo công nợ đầu kỳ không hợp lệ. Toàn bộ lô đã bị từ chối, chưa có bút toán nào được ghi.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_BATCH_INVALID_ITEMS":
      return {
        code,
        message: "Danh sách bút toán trong lô import không hợp lệ hoặc đang trống.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_BATCH_LIMIT_EXCEEDED":
      return {
        code,
        message: "Mỗi lô import hàng loạt chỉ hỗ trợ tối đa 500 dòng. Vui lòng chia nhỏ tệp.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_BATCH_ROW_INVALID":
      return {
        code,
        message:
          "Một hoặc nhiều dòng trong lô import không hợp lệ. Toàn bộ lô đã được hoàn tác (chưa có chứng từ nào được ghi).",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_OPENING_BATCH_SIZE_INVALID":
      return {
        code,
        message: `Số lượng dòng trong lô đầu kỳ phải từ 1 đến ${VFIN_UI_MAX_OPENING_BATCH_ITEMS} Vendor. Toàn bộ lô chưa được ghi.`,
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_OPENING_BATCH_DUPLICATE_VENDOR":
      return {
        code,
        message:
          "Lô khởi tạo có Vendor bị trùng lặp. Toàn bộ lô đã bị từ chối nguyên vẹn, chưa có bút toán nào được ghi.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_OPENING_BATCH_EMPTY":
      return {
        code,
        message:
          "Lô khởi tạo phải có ít nhất một Vendor có số dư lớn hơn 0 ₫. Chưa có bút toán nào được ghi.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_RECONCILIATION_NOT_FOUND":
      return {
        code,
        message: "Không tìm thấy bản ghi đối soát yêu cầu.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_EVIDENCE_TARGET_INVALID":
    case "VENDOR_FINANCE_EVIDENCE_NOT_FOUND":
      return {
        code,
        message: "Không tìm thấy thông tin ảnh bằng chứng hoặc đối tượng liên kết.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_EVIDENCE_MIME_INVALID":
    case "VENDOR_FINANCE_EVIDENCE_CONTENT_INVALID":
      return {
        code,
        message: "Tệp tải lên không phải ảnh JPEG hoặc PNG hợp lệ.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_EVIDENCE_SIZE_INVALID":
      return {
        code,
        message: "Dung lượng ảnh bằng chứng không hợp lệ (tối đa 10 MB).",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_EVIDENCE_CHECKSUM_INVALID":
      return {
        code,
        message: "Ảnh tải lên không khớp mã kiểm tra toàn vẹn (SHA-256). Vui lòng thử tải lại ảnh.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_EVIDENCE_UPLOAD_MISSING":
      return {
        code,
        message: "Ảnh bằng chứng chưa được tải lên kho lưu trữ thành công. Vui lòng bấm Thử tải lại ảnh.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_EVIDENCE_ALREADY_ATTACHED":
      return {
        code,
        message: "Bút toán hoặc kỳ đối soát này đã có ảnh bằng chứng được xác nhận trước đó.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED":
      return {
        code,
        message: "Phiên tải ảnh bằng chứng đã hết hạn. Vui lòng bấm Thử tải lại ảnh để cấp phiên mới.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_STORAGE_UNAVAILABLE":
      return {
        code,
        message:
          "Kho lưu trữ ảnh bằng chứng tạm thời gián đoạn. Bút toán tiền đã lưu vẫn an toàn; bạn có thể thử tải lại ảnh sau.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_SEARCH_INVALID":
    case "VENDOR_FINANCE_QUERY_INVALID":
    case "VENDOR_FINANCE_CURSOR_INVALID":
      return {
        code,
        message: "Tham số tra cứu hoặc phân trang không hợp lệ.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "VENDOR_FINANCE_PAYLOAD_INVALID":
    case "INVALID_JSON":
    case "REQUEST_BODY_TOO_LARGE":
      return {
        code,
        message: "Dữ liệu gửi lên không đúng định dạng quy định của hệ thống.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "NOT_FOUND":
      return {
        code,
        message: "Tính năng hoặc tài nguyên hiện không khả dụng.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "FINANCE_PERIOD_CLOSED":
      return {
        code,
        message:
          "Kỳ công nợ được chọn đã khóa sổ. Vui lòng chọn một Kỳ công nợ đang mở để hạch toán hoặc liên hệ Quản trị viên toàn quyền (Full Admin) để mở lại kỳ công nợ.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "FINANCE_PERIOD_REQUIRED":
      return {
        code,
        message: "Vui lòng chọn Kỳ công nợ trước khi ghi nhận.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "FINANCE_PERIOD_OVERLAP":
      return {
        code,
        message: "Khoảng ngày của kỳ công nợ mới bị trùng lặp với kỳ công nợ đã tồn tại.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "FINANCE_PERIOD_CODE_EXISTS":
      return {
        code,
        message: "Mã kỳ công nợ đã tồn tại trong hệ thống. Vui lòng nhập mã khác.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "FINANCE_PERIOD_VERSION_CONFLICT":
      return {
        code,
        message: "Trạng thái kỳ công nợ vừa bị thay đổi bởi phiên khác. Vui lòng tải lại danh sách kỳ.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "FINANCE_PERIOD_ALREADY_CLOSED":
      return {
        code,
        message: "Kỳ công nợ này đã được khóa trước đó.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "FINANCE_PERIOD_ALREADY_OPEN":
      return {
        code,
        message: "Kỳ công nợ này hiện đang ở trạng thái mở.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "FINANCE_PERIOD_NOT_EMPTY":
      return {
        code,
        message:
          "Kỳ công nợ này đã có bút toán hạch toán nên không thể xóa. Bạn chỉ có thể sửa tên hiển thị hoặc khóa kỳ.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "FINANCE_PERIOD_DATES_LOCKED_BY_ENTRIES":
      return {
        code,
        message:
          "Kỳ công nợ đã có bút toán gắn vào nên không được đổi khoảng ngày (chỉ được sửa tên hiển thị).",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "FINANCE_PERIOD_NOT_FOUND":
      return {
        code,
        message: "Không tìm thấy kỳ công nợ yêu cầu.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    case "FINANCE_PERIOD_QUERY_INVALID":
    case "FINANCE_PERIOD_INVALID":
    case "FINANCE_PERIOD_CODE_INVALID":
    case "FINANCE_PERIOD_LABEL_INVALID":
      return {
        code,
        message: "Thông tin kỳ công nợ (mã kỳ, tên kỳ hoặc khoảng ngày) không hợp lệ.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_DUE_DATE_NOT_ALLOWED":
      return {
        code,
        message:
          "Hạn phải trả không hợp lệ hoặc không được áp dụng cho loại bút toán này (hoặc đang trước Ngày thực hiện giao dịch).",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_REFERENCE_DOC_INVALID":
      return {
        code,
        message: "Số chứng từ tham chiếu không hợp lệ.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_REVERSAL_DATE_INVALID":
      return {
        code,
        message:
          "Ngày thực hiện giao dịch của bút toán hoàn tác không được trước ngày của bút toán gốc.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_PARTNER_KIND_INVALID":
      return {
        code,
        message: "Loại đối tác (Vendor / CTV) không hợp lệ.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_TAX_TYPE_INVALID":
      return {
        code,
        message: "Loại thuế (VAT / TNCN) không hợp lệ.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_TAX_RATE_INVALID":
      return {
        code,
        message: "Thuế suất (%) không hợp lệ. Vui lòng nhập từ 0% đến 100%.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_TAX_AMOUNT_INVALID":
      return {
        code,
        message: "Số tiền thuế không hợp lệ (phải là số nguyên VND >= 0).",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: true,
      };
    case "VENDOR_FINANCE_PARTNER_TAX_TYPE_REQUIRED":
    case "VENDOR_FINANCE_TAX_NOT_ALLOWED_ON_ENTRY_TYPE":
      return {
        code,
        message:
          "Đối tác chưa được phân loại thuế (VAT / TNCN) hoặc loại bút toán này không áp dụng thuế phát sinh. Vui lòng phân loại thuế cho đối tác trước.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_IMMEDIATE_TAX_SETTLE_INVALID":
      return {
        code,
        message:
          "Chỉ được đánh dấu thanh toán / nộp thuế ngay khi chứng từ có phát sinh tiền thuế dương (> 0).",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_TAX_SETTLEMENT_NOT_FOUND":
    case "VENDOR_FINANCE_TAX_SETTLEMENT_INVALID":
      return {
        code,
        message: "Không tìm thấy phiếu tất toán / nộp thuế hợp lệ.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_TAX_ALREADY_SETTLED":
    case "VENDOR_FINANCE_ENTRY_TAX_ALREADY_SETTLED":
      return {
        code,
        message:
          "Thuế của chứng từ này đã được xác nhận thanh toán / nộp NSNN. Cần hoàn tác phiếu tất toán thuế trước khi sửa thuế hoặc hoàn tác bút toán.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_TAX_SETTLEMENT_ALREADY_REVERSED":
      return {
        code,
        message: "Phiếu tất toán thuế này đã được hoàn tác trước đó.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_TAX_SETTLEMENT_EMPTY":
    case "VENDOR_FINANCE_TAX_SETTLEMENT_DUPLICATE_ENTRY":
      return {
        code,
        message: "Danh sách chứng từ chọn tất toán thuế bị trống hoặc có dòng trùng lặp.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_TAX_SETTLEMENT_ENTRY_INELIGIBLE":
      return {
        code,
        message:
          "Chứng từ được chọn không đủ điều kiện tất toán thuế (phải cùng một loại thuế VAT hoặc TNCN, có tiền thuế > 0 và chưa hoàn tác).",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_TAX_PAID_DATE_BEFORE_ENTRY":
      return {
        code,
        message:
          "Ngày thanh toán / nộp thuế không được trước ngày thực hiện giao dịch của chứng từ gốc.",
        shouldRotateIdempotencyKey: true,
        isWholeBatchRollback: false,
      };
    case "VENDOR_FINANCE_UNAVAILABLE":
    default: {
      if (httpStatus === 401) {
        return {
          code: "UNAUTHENTICATED",
          message: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
          shouldRotateIdempotencyKey: false,
          isWholeBatchRollback: false,
        };
      }
      if (httpStatus === 403) {
        return {
          code: "VENDOR_FINANCE_ACCESS_DENIED",
          message: "Bạn không có quyền thực hiện thao tác này.",
          shouldRotateIdempotencyKey: false,
          isWholeBatchRollback: false,
        };
      }
      return {
        code,
        message: "Hệ thống tạm thời gián đoạn hoặc chưa phản hồi hợp lệ. Vui lòng thử lại.",
        shouldRotateIdempotencyKey: false,
        isWholeBatchRollback: false,
      };
    }
  }
}

// -----------------------------------------------------------------------------
// 8. Browser Evidence File Preflight, SHA-256 & Safe Two-Phase Upload Runner
// -----------------------------------------------------------------------------
export type ClientEvidenceFileLike = {
  readonly name: string;
  readonly type: string;
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
};

export function validateEvidenceFilePreflight(file: {
  name?: string;
  type: string;
  size: number;
}):
  | { ok: true; mime_type: VendorFinanceEvidenceMimeType; size_bytes: number }
  | { ok: false; message: string } {
  if (file.type !== "image/jpeg" && file.type !== "image/png") {
    return {
      ok: false,
      message: "Chỉ chấp nhận tệp ảnh bằng chứng định dạng JPEG (.jpg, .jpeg) hoặc PNG (.png).",
    };
  }
  if (!Number.isSafeInteger(file.size) || file.size < 1) {
    return {
      ok: false,
      message: "Tệp ảnh bằng chứng đang rỗng (0 byte). Vui lòng chọn tệp hợp lệ.",
    };
  }
  if (file.size > VFIN_UI_EVIDENCE_MAX_BYTES) {
    return {
      ok: false,
      message: `Ảnh bằng chứng vượt quá giới hạn 10 MB (hiện tại: ${formatFileSizeVi(file.size)}).`,
    };
  }
  return {
    ok: true,
    mime_type: file.type,
    size_bytes: file.size,
  };
}

export async function computeBrowserSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("WEB_CRYPTO_UNAVAILABLE");
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", buffer);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

export type EvidenceUploadResumeState = {
  target_kind: VendorFinanceEvidenceTargetKind;
  target_id: string;
  evidence_id: string;
  mime_type: VendorFinanceEvidenceMimeType;
  size_bytes: number;
  checksum_sha256: string;
  upload_url: string;
  upload_headers: Readonly<Record<string, string>>;
  expires_at: string;
  put_completed: boolean;
};

export type EvidenceUploadStepResult =
  | {
      ok: true;
      evidence: VendorFinanceEvidenceSummary;
      replayed: boolean;
    }
  | {
      ok: false;
      stage: "preflight" | "reserve" | "put" | "finalize";
      code: string;
      message: string;
      alreadyAttached: boolean;
      resumeState: EvidenceUploadResumeState | null;
    };

function isReservationStillUsable(expiresAt: string, nowMs: number): boolean {
  const parsed = Date.parse(expiresAt);
  if (!Number.isFinite(parsed)) return false;
  return parsed > nowMs + 15_000;
}

async function readSafeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

/**
 * Executes `reserve -> PUT -> finalize` strictly against an ALREADY COMMITTED
 * `entry_id` or `reconciliation_id`.
 *
 * Guarantee:
 * - Never calls `POST .../entries` or `POST .../reconciliations`.
 * - If `PUT` or `finalize` fails on a transient error, returns `resumeState` so
 *   retrying can resume or cleanly create a fresh reservation on the same `target_id`
 *   without duplicating or losing the committed money entry.
 */
export async function uploadEvidenceForCommittedTarget(input: {
  target_kind: VendorFinanceEvidenceTargetKind;
  target_id: string;
  file: ClientEvidenceFileLike;
  resumeState?: EvidenceUploadResumeState | null;
  fetchImpl?: typeof fetch;
  createIdempotencyKey?: () => string;
  nowMs?: () => number;
}): Promise<EvidenceUploadStepResult> {
  const fetchFn = input.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const makeIdemKey = input.createIdempotencyKey ?? createClientIdempotencyKey;
  const getNowMs = input.nowMs ?? (() => Date.now());

  const preflight = validateEvidenceFilePreflight(input.file);
  if (!preflight.ok) {
    return {
      ok: false,
      stage: "preflight",
      code: "VENDOR_FINANCE_EVIDENCE_MIME_INVALID",
      message: preflight.message,
      alreadyAttached: false,
      resumeState: null,
    };
  }

  let buffer: ArrayBuffer;
  let checksumSha256: string;
  try {
    buffer = await input.file.arrayBuffer();
    if (buffer.byteLength !== preflight.size_bytes) {
      return {
        ok: false,
        stage: "preflight",
        code: "VENDOR_FINANCE_EVIDENCE_SIZE_INVALID",
        message: "Kích thước tệp ảnh đã thay đổi trong lúc đọc. Vui lòng chọn lại tệp ảnh.",
        alreadyAttached: false,
        resumeState: null,
      };
    }
    checksumSha256 = await computeBrowserSha256Hex(buffer);
  } catch {
    return {
      ok: false,
      stage: "preflight",
      code: "WEB_CRYPTO_READ_FAILED",
      message:
        "Trình duyệt không thể đọc hoặc tính mã kiểm tra SHA-256 cho ảnh (yêu cầu kết nối HTTPS an toàn).",
      alreadyAttached: false,
      resumeState: null,
    };
  }

  const normalizedTargetId = input.target_id.toLowerCase();

  const tryFinalize = async (
    state: EvidenceUploadResumeState,
  ): Promise<
    | { kind: "done"; evidence: VendorFinanceEvidenceSummary; replayed: boolean }
    | { kind: "need_fresh_reserve" }
    | { kind: "error"; result: Extract<EvidenceUploadStepResult, { ok: false }> }
  > => {
    const finalizeReq = buildFinalizeEvidenceRequest();
    let finalizeRes: Response;
    try {
      finalizeRes = await fetchFn(buildFinalizeEvidenceUrl(state.evidence_id), {
        method: "POST",
        headers: finalizeReq.headers,
        body: JSON.stringify(finalizeReq.body),
      });
    } catch {
      return {
        kind: "error",
        result: {
          ok: false,
          stage: "finalize",
          code: "NETWORK_ERROR",
          message:
            "Mất kết nối khi xác nhận hoàn tất ảnh bằng chứng. Bút toán đã lưu an toàn; hãy bấm Thử tải lại ảnh.",
          alreadyAttached: false,
          resumeState: state,
        },
      };
    }

    const finalizePayload = await readSafeJson(finalizeRes);
    if (!finalizeRes.ok) {
      const classified = classifyVendorFinanceError(finalizePayload, finalizeRes.status);
      if (
        classified.code === "VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED" ||
        classified.code === "VENDOR_FINANCE_EVIDENCE_UPLOAD_MISSING" ||
        classified.code === "VENDOR_FINANCE_EVIDENCE_NOT_FOUND"
      ) {
        return { kind: "need_fresh_reserve" };
      }
      return {
        kind: "error",
        result: {
          ok: false,
          stage: "finalize",
          code: classified.code,
          message: classified.message,
          alreadyAttached: classified.code === "VENDOR_FINANCE_EVIDENCE_ALREADY_ATTACHED",
          resumeState:
            classified.code === "VENDOR_FINANCE_STORAGE_UNAVAILABLE" ||
            classified.code === "VENDOR_FINANCE_UNAVAILABLE"
              ? state
              : null,
        },
      };
    }

    const parsedFinalize = parseEvidenceFinalizeEnvelope(finalizePayload);
    if (!parsedFinalize) {
      return {
        kind: "error",
        result: {
          ok: false,
          stage: "finalize",
          code: "INVALID_RESPONSE",
          message:
            "Phản hồi xác nhận ảnh từ máy chủ không hợp lệ. Vui lòng tải lại dữ liệu trước khi thử lại.",
          alreadyAttached: false,
          resumeState: null,
        },
      };
    }

    return {
      kind: "done",
      evidence: {
        evidence_id: parsedFinalize.evidence.evidence_id,
        status: "READY",
        mime_type: parsedFinalize.evidence.mime_type,
        size_bytes: parsedFinalize.evidence.size_bytes,
        checksum_sha256: parsedFinalize.evidence.checksum_sha256,
        finalized_at: parsedFinalize.evidence.finalized_at,
      },
      replayed: parsedFinalize.replayed,
    };
  };

  const tryPutAndFinalize = async (
    state: EvidenceUploadResumeState,
    allowFallbackReserve: boolean,
  ): Promise<
    | { kind: "done"; evidence: VendorFinanceEvidenceSummary; replayed: boolean }
    | { kind: "need_fresh_reserve" }
    | { kind: "error"; result: Extract<EvidenceUploadStepResult, { ok: false }> }
  > => {
    let currentState = state;
    if (!currentState.put_completed) {
      let putRes: Response;
      try {
        putRes = await fetchFn(currentState.upload_url, {
          method: "PUT",
          headers: currentState.upload_headers,
          body: buffer,
        });
      } catch {
        return {
          kind: "error",
          result: {
            ok: false,
            stage: "put",
            code: "STORAGE_PUT_NETWORK_ERROR",
            message:
              "Tải ảnh lên kho lưu trữ không thành công do lỗi kết nối. Bút toán đã lưu an toàn; hãy bấm Thử tải lại ảnh.",
            alreadyAttached: false,
            resumeState: currentState,
          },
        };
      }

      if (!putRes.ok) {
        if (allowFallbackReserve && (putRes.status === 401 || putRes.status === 403)) {
          return { kind: "need_fresh_reserve" };
        }
        return {
          kind: "error",
          result: {
            ok: false,
            stage: "put",
            code: `STORAGE_PUT_${putRes.status}`,
            message:
              "Kho lưu trữ từ chối hoặc tạm thời lỗi khi nhận tệp ảnh. Bút toán đã lưu an toàn; hãy bấm Thử tải lại ảnh.",
            alreadyAttached: false,
            resumeState: putRes.status >= 500 ? currentState : null,
          },
        };
      }

      currentState = { ...currentState, put_completed: true };
    }

    return tryFinalize(currentState);
  };

  // Attempt resume if same target + same file + non-expired reservation
  const existing = input.resumeState ?? null;
  if (
    existing &&
    existing.target_kind === input.target_kind &&
    existing.target_id === normalizedTargetId &&
    existing.mime_type === preflight.mime_type &&
    existing.size_bytes === preflight.size_bytes &&
    existing.checksum_sha256 === checksumSha256 &&
    isReservationStillUsable(existing.expires_at, getNowMs())
  ) {
    const resumed = await tryPutAndFinalize(existing, true);
    if (resumed.kind === "done") {
      return { ok: true, evidence: resumed.evidence, replayed: resumed.replayed };
    }
    if (resumed.kind === "error") {
      return resumed.result;
    }
    // `need_fresh_reserve`: fall through to reserve a fresh upload slot!
  }

  // Step 1: Reserve a fresh upload slot on the committed `target_id`
  const reserveBuilt = buildReserveEvidenceRequest({
    target_kind: input.target_kind,
    target_id: normalizedTargetId,
    mime_type: preflight.mime_type,
    size_bytes: preflight.size_bytes,
    checksum_sha256: checksumSha256,
    idempotency_key: makeIdemKey(),
  });
  if (!reserveBuilt.ok) {
    return {
      ok: false,
      stage: "reserve",
      code: "VENDOR_FINANCE_PAYLOAD_INVALID",
      message: reserveBuilt.message,
      alreadyAttached: false,
      resumeState: null,
    };
  }

  let reserveRes: Response;
  try {
    reserveRes = await fetchFn(buildReserveEvidenceUrl(), {
      method: "POST",
      headers: reserveBuilt.request.headers,
      body: JSON.stringify(reserveBuilt.request.body),
    });
  } catch {
    return {
      ok: false,
      stage: "reserve",
      code: "NETWORK_ERROR",
      message:
        "Mất kết nối khi khởi tạo phiên tải ảnh bằng chứng. Bút toán đã lưu an toàn; hãy bấm Thử tải lại ảnh.",
      alreadyAttached: false,
      resumeState: null,
    };
  }

  const reservePayload = await readSafeJson(reserveRes);
  if (!reserveRes.ok) {
    const classified = classifyVendorFinanceError(reservePayload, reserveRes.status);
    return {
      ok: false,
      stage: "reserve",
      code: classified.code,
      message: classified.message,
      alreadyAttached: classified.code === "VENDOR_FINANCE_EVIDENCE_ALREADY_ATTACHED",
      resumeState: null,
    };
  }

  const parsedReserve = parseEvidenceReserveEnvelope(reservePayload);
  if (!parsedReserve) {
    return {
      ok: false,
      stage: "reserve",
      code: "INVALID_RESPONSE",
      message: "Phản hồi cấp phiên tải ảnh từ máy chủ không hợp lệ.",
      alreadyAttached: false,
      resumeState: null,
    };
  }

  const freshState: EvidenceUploadResumeState = {
    target_kind: parsedReserve.target_kind,
    target_id: parsedReserve.target_id,
    evidence_id: parsedReserve.evidence_id,
    mime_type: parsedReserve.mime_type,
    size_bytes: parsedReserve.size_bytes,
    checksum_sha256: parsedReserve.checksum_sha256,
    upload_url: parsedReserve.upload.url,
    upload_headers: parsedReserve.upload.headers,
    expires_at: parsedReserve.upload.expires_at,
    put_completed: false,
  };

  // Step 2 & 3: PUT to presigned R2 URL -> Finalize on server
  const freshAttempt = await tryPutAndFinalize(freshState, false);
  if (freshAttempt.kind === "done") {
    return { ok: true, evidence: freshAttempt.evidence, replayed: freshAttempt.replayed };
  }
  if (freshAttempt.kind === "error") {
    return freshAttempt.result;
  }
  return {
    ok: false,
    stage: "finalize",
    code: "VENDOR_FINANCE_EVIDENCE_RESERVATION_EXPIRED",
    message: "Phiên tải ảnh bằng chứng đã hết hạn. Vui lòng bấm Thử tải lại ảnh.",
    alreadyAttached: false,
    resumeState: null,
  };
}

// -----------------------------------------------------------------------------
// 9. Active Sub-Ledger Resolution & Lost-Response Ambiguous Retry Guard (VFIN-05)
// -----------------------------------------------------------------------------

/**
 * Resolves the active accountant's sub-ledger for `RecordVendorEntryDialog`.
 * Never falls back to a handed-over historical accountant's book on the same
 * `(project_id, contract_type)`, because server RPCs always write to the current
 * active accountant's book. When the active accountant's book has not been
 * initialized yet, `sub_ledger` is `null` and `current_payable_minor` is `"0"`.
 */
export function resolveActiveProjectSubLedgerForRecord(input: {
  sub_ledgers: readonly VendorFinanceDetailSubLedger[];
  project_id: string;
  contract_type: ClassifiedVendorFinanceContractType;
  active_accountant_ref: string | null;
}): {
  sub_ledger: VendorFinanceDetailSubLedger | null;
  current_payable_minor: string;
} {
  const matched =
    input.sub_ledgers.find(
      (sub) =>
        sub.ledger_scope === "PROJECT_ACCOUNTANT" &&
        sub.project_id === input.project_id &&
        sub.contract_type === input.contract_type &&
        sub.is_active_assignment &&
        (input.active_accountant_ref
          ? sub.accountant_ref === input.active_accountant_ref
          : true),
    ) ?? null;
  return {
    sub_ledger: matched,
    current_payable_minor: matched?.current_balance_minor ?? "0",
  };
}

export type RecordEntryDialogDraftState = {
  project_id: string;
  period_id?: string;
  contract_type: ClassifiedVendorFinanceContractType;
  entry_type: DialogRecordVendorFinanceEntryType;
  amount_input: string;
  offset_amount_input: string;
  effective_date: string;
  reason: string;
  idempotency_key: string;
  ambiguous_retry_locked: boolean;
};

/**
 * Determines whether a mutation response (or network failure) leaves the server
 * commit state unknown, requiring the dialog to freeze its payload and
 * `idempotency_key` until the user either retries the exact same request or
 * reloads the ledger to verify before starting a new request.
 */
export function isAmbiguousMutationOutcome(
  input:
    | { kind: "network_error" }
    | { kind: "invalid_ok_envelope" }
    | {
        kind: "http_error";
        http_status: number;
        classified: ClassifiedVendorFinanceError;
      },
): boolean {
  if (input.kind === "network_error" || input.kind === "invalid_ok_envelope") {
    return true;
  }
  if (input.classified.shouldRotateIdempotencyKey) {
    return false;
  }
  if (
    input.http_status === 401 ||
    input.http_status === 403 ||
    input.classified.code === "UNAUTHENTICATED" ||
    input.classified.code === "ACTOR_NOT_AVAILABLE" ||
    input.classified.code === "CSRF_ORIGIN_DENIED" ||
    input.classified.code === "VENDOR_FINANCE_ACCESS_DENIED" ||
    input.classified.code === "VENDOR_FINANCE_RECORD_DENIED" ||
    input.classified.code === "VENDOR_FINANCE_PROJECT_ACCESS_DENIED"
  ) {
    return false;
  }
  return true;
}

/**
 * Applies a field edit to `RecordVendorEntryDialog` draft state.
 * When `ambiguous_retry_locked` is true (after a lost/corrupted response),
 * edits and idempotency-key rotation are strictly blocked so the user cannot
 * mutate the reason/amount and accidentally submit a second payment batch.
 */
export function applyRecordEntryDialogDraftEdit(
  state: RecordEntryDialogDraftState,
  patch: Partial<
    Pick<
      RecordEntryDialogDraftState,
      | "project_id"
      | "period_id"
      | "contract_type"
      | "entry_type"
      | "amount_input"
      | "offset_amount_input"
      | "effective_date"
      | "reason"
    >
  >,
  nextIdempotencyKey: () => string = createClientIdempotencyKey,
): RecordEntryDialogDraftState {
  if (state.ambiguous_retry_locked) {
    return state;
  }
  return {
    ...state,
    ...patch,
    idempotency_key: nextIdempotencyKey(),
  };
}

/**
 * Determines whether the `RecordVendorEntryDialog` may be dismissed via
 * `Hủy`, `×`, `Escape`, or clicking the backdrop.
 * When `ambiguous_retry_locked` is true, dismissal is strictly blocked so the
 * in-flight/ambiguous payload and `idempotency_key` are never lost.
 */
export function canDismissRecordEntryDialog(input: {
  submitting: boolean;
  retrying_evidence: boolean;
  reloading_ledger?: boolean;
  ambiguous_retry_locked: boolean;
}): boolean {
  if (
    input.submitting ||
    input.retrying_evidence ||
    Boolean(input.reloading_ledger) ||
    input.ambiguous_retry_locked
  ) {
    return false;
  }
  return true;
}

/**
 * Evaluates a user attempt to close `RecordVendorEntryDialog` (`Hủy` / `×` / `Escape` / backdrop).
 * While `ambiguous_retry_locked` is true (e.g., server committed the payment batch
 * but the response was lost), closing is rejected and the original `state`
 * (including payload and `idempotency_key`) is preserved unchanged.
 */
export function attemptCloseRecordEntryDialog(
  state: RecordEntryDialogDraftState,
  defaults: Pick<
    RecordEntryDialogDraftState,
    "project_id" | "contract_type" | "entry_type" | "effective_date"
  >,
  flags?: {
    submitting?: boolean;
    retrying_evidence?: boolean;
    reloading_ledger?: boolean;
  },
  nextIdempotencyKey: () => string = createClientIdempotencyKey,
): {
  allow_close: boolean;
  next_state: RecordEntryDialogDraftState;
} {
  if (
    !canDismissRecordEntryDialog({
      submitting: Boolean(flags?.submitting),
      retrying_evidence: Boolean(flags?.retrying_evidence),
      reloading_ledger: Boolean(flags?.reloading_ledger),
      ambiguous_retry_locked: state.ambiguous_retry_locked,
    })
  ) {
    return {
      allow_close: false,
      next_state: state,
    };
  }
  return {
    allow_close: true,
    next_state: {
      project_id: defaults.project_id,
      ...(state.period_id !== undefined ? { period_id: "" } : {}),
      contract_type: defaults.contract_type,
      entry_type: defaults.entry_type,
      amount_input: "",
      offset_amount_input: "",
      effective_date: defaults.effective_date,
      reason: "",
      idempotency_key: nextIdempotencyKey(),
      ambiguous_retry_locked: false,
    },
  };
}

/**
 * Transitions `RecordEntryDialogDraftState` after a submission attempt.
 * - On an ambiguous outcome (`network_error`, `invalid_ok_envelope`, or ambiguous `5xx`),
 *   locks the dialog (`ambiguous_retry_locked: true`) and preserves the exact payload and `idempotency_key`.
 * - Only unlocks after a definitive response (`ok` or non-ambiguous `http_error`) for a retry
 *   sent with the same request and same `idempotency_key`.
 */
export function applyRecordEntryMutationOutcome(
  state: RecordEntryDialogDraftState,
  outcome:
    | { kind: "ok" }
    | { kind: "network_error" }
    | { kind: "invalid_ok_envelope" }
    | {
        kind: "http_error";
        http_status: number;
        classified: ClassifiedVendorFinanceError;
      },
  nextIdempotencyKey: () => string = createClientIdempotencyKey,
): RecordEntryDialogDraftState {
  if (outcome.kind === "ok") {
    return {
      ...state,
      ambiguous_retry_locked: false,
    };
  }
  if (outcome.kind !== "http_error" || isAmbiguousMutationOutcome(outcome)) {
    return {
      ...state,
      ambiguous_retry_locked: true,
    };
  }
  return {
    ...state,
    ambiguous_retry_locked: false,
    idempotency_key: outcome.classified.shouldRotateIdempotencyKey
      ? nextIdempotencyKey()
      : state.idempotency_key,
  };
}

export type ReconciledLedgerSnapshotForAmbiguousRetry = {
  has_active_book: boolean;
  current_payable_minor: string;
  shared_advance_balance_minor: string;
  latest_entries: readonly VendorFinanceEntryProjection[];
};

/**
 * Reloads and validates both the vendor detail summary and the active sub-ledger's
 * latest entries so the user can inspect the authoritative server ledger state
 * inside `RecordVendorEntryDialog` before deciding whether to open a new request.
 */
export async function reloadLedgerForAmbiguousRetryVerification(input: {
  vendor_id: string;
  partner_kind?: VendorFinancePartnerKind;
  project_id: string;
  contract_type: ClassifiedVendorFinanceContractType;
  active_accountant_ref: string | null;
  fetch_impl?: typeof fetch;
}): Promise<
  | { ok: true; snapshot: ReconciledLedgerSnapshotForAmbiguousRetry }
  | { ok: false; message: string }
> {
  const fetchImpl = input.fetch_impl ?? fetch;
  const partnerKind = normalizeUiPartnerKindInput(input.partner_kind);
  try {
    const [detailRes, entriesRes] = await Promise.all([
      fetchImpl(buildVendorDetailUrl(input.vendor_id, { partner_kind: partnerKind }), {
        method: "GET",
        cache: "no-store",
      }),
      fetchImpl(
        buildVendorEntriesUrl(input.vendor_id, {
          partner_kind: partnerKind,
          ledger_scope: "PROJECT_ACCOUNTANT",
          project_id: input.project_id,
          accountant_ref: input.active_accountant_ref ?? undefined,
          contract_type: input.contract_type,
          page_size: 5,
        }),
        {
          method: "GET",
          cache: "no-store",
        },
      ),
    ]);

    if (!detailRes.ok || !entriesRes.ok) {
      return {
        ok: false,
        message:
          "Không thể tải lại sổ từ máy chủ để đối chiếu. Dữ liệu và Idempotency-Key vẫn được giữ nguyên; vui lòng thử tải lại sổ hoặc bấm Thử gửi lại yêu cầu này.",
      };
    }

    const [detailJson, entriesJson]: [unknown, unknown] = await Promise.all([
      detailRes.json().catch(() => null),
      entriesRes.json().catch(() => null),
    ]);
    const detailParsed = parseVendorDetailEnvelope(detailJson);
    const entriesParsed = parseVendorEntriesPageEnvelope(entriesJson);
    if (
      !detailParsed ||
      !entriesParsed ||
      detailParsed.vendor.vendor_id !== input.vendor_id ||
      entriesParsed.vendor_id !== input.vendor_id
    ) {
      return {
        ok: false,
        message:
          "Dữ liệu sổ tải về không hợp lệ nên chưa thể đối chiếu. Dữ liệu và Idempotency-Key vẫn được giữ nguyên.",
      };
    }

    const resolved = resolveActiveProjectSubLedgerForRecord({
      sub_ledgers: detailParsed.sub_ledgers,
      project_id: input.project_id,
      contract_type: input.contract_type,
      active_accountant_ref: input.active_accountant_ref,
    });

    return {
      ok: true,
      snapshot: {
        has_active_book: resolved.sub_ledger !== null,
        current_payable_minor: resolved.current_payable_minor,
        shared_advance_balance_minor: detailParsed.vendor.shared_advance_balance_minor,
        latest_entries: entriesParsed.entries.slice(0, 3),
      },
    };
  } catch {
    return {
      ok: false,
      message:
        "Mất kết nối mạng khi tải lại sổ để đối chiếu. Dữ liệu và Idempotency-Key vẫn được giữ nguyên; vui lòng thử tải lại sổ hoặc bấm Thử gửi lại yêu cầu này.",
    };
  }
}

/**
 * Unlocks `RecordVendorEntryDialog` to start a new request ONLY AFTER a ledger
 * reload has succeeded (`reconciled_snapshot !== null`) and been presented to
 * the user for reconciliation. If `reconciled_snapshot` is null, refuses to unlock
 * and preserves the locked payload and `idempotency_key`.
 */
export function unlockRecordEntryDialogAfterLedgerReconciliation(
  state: RecordEntryDialogDraftState,
  reconciled_snapshot: ReconciledLedgerSnapshotForAmbiguousRetry | null,
  defaults: Pick<
    RecordEntryDialogDraftState,
    "project_id" | "contract_type" | "entry_type" | "effective_date"
  >,
  nextIdempotencyKey: () => string = createClientIdempotencyKey,
): {
  unlocked: boolean;
  next_state: RecordEntryDialogDraftState;
} {
  if (!reconciled_snapshot) {
    return {
      unlocked: false,
      next_state: state,
    };
  }
  return {
    unlocked: true,
    next_state: {
      project_id: defaults.project_id,
      ...(state.period_id !== undefined ? { period_id: "" } : {}),
      contract_type: defaults.contract_type,
      entry_type: defaults.entry_type,
      amount_input: "",
      offset_amount_input: "",
      effective_date: defaults.effective_date,
      reason: "",
      idempotency_key: nextIdempotencyKey(),
      ambiguous_retry_locked: false,
    },
  };
}

export interface MonthlyReportOpeningTotals {
  opening_payable_minor: string;
  opening_advance_minor: string;
  opening_payable_in_month_minor: string;
  opening_advance_in_month_minor: string;
  has_in_month_opening: boolean;
}

/**
 * Summarizes non-netted opening balances (carried from prior months plus
 * in-month opening entries) and in-month opening totals across visible
 * monthly report sub-ledger rows using exact BigInt arithmetic.
 */
export function summarizeMonthlyReportOpeningTotals(
  rows: readonly Pick<
    VendorFinanceMonthlyReportRow,
    | "balance_before_month_minor"
    | "opening_payable_in_month_minor"
    | "opening_advance_in_month_minor"
  >[],
): MonthlyReportOpeningTotals {
  let openingPayable = BigInt(0);
  let openingAdvance = BigInt(0);
  let openingPayableInMonth = BigInt(0);
  let openingAdvanceInMonth = BigInt(0);

  for (const row of rows) {
    const balanceBefore = BigInt(row.balance_before_month_minor);
    const inMonthPayable = BigInt(row.opening_payable_in_month_minor);
    const inMonthAdvance = BigInt(row.opening_advance_in_month_minor);
    const effectiveOpening = balanceBefore + inMonthPayable - inMonthAdvance;

    if (effectiveOpening > BigInt(0)) {
      openingPayable += effectiveOpening;
    } else if (effectiveOpening < BigInt(0)) {
      openingAdvance += -effectiveOpening;
    }

    openingPayableInMonth += inMonthPayable;
    openingAdvanceInMonth += inMonthAdvance;
  }

  return {
    opening_payable_minor: openingPayable.toString(),
    opening_advance_minor: openingAdvance.toString(),
    opening_payable_in_month_minor: openingPayableInMonth.toString(),
    opening_advance_in_month_minor: openingAdvanceInMonth.toString(),
    has_in_month_opening:
      openingPayableInMonth !== BigInt(0) || openingAdvanceInMonth !== BigInt(0),
  };
}

export type MonthlyReportPartnerFilterOption = {
  id: string;
  label: string;
  keywords: string;
  displayName: string;
  kindLabel: "Vendor" | "CTV";
  partnerKind: VendorFinancePartnerKind;
  accountUsername: string | null;
};

/** Builds scope-filtered combobox options for Đối tác (Vendor / CTV) on `/finance/reports`. */
export function buildMonthlyReportPartnerFilterOptions(
  contextData: Pick<VendorFinanceActorContextOptionsResponse, "vendors" | "collaborators"> | null,
  partnerKindFilter: VendorFinancePartnerKindFilter,
): MonthlyReportPartnerFilterOption[] {
  const list: MonthlyReportPartnerFilterOption[] = [];
  const seen = new Set<string>();
  if (partnerKindFilter === "ALL" || partnerKindFilter === "VENDOR") {
    for (const vendor of contextData?.vendors ?? []) {
      if (seen.has(vendor.vendor_id)) continue;
      seen.add(vendor.vendor_id);
      const accountUsername = vendor.account_username ?? null;
      list.push({
        id: vendor.vendor_id,
        displayName: vendor.display_name,
        kindLabel: "Vendor",
        partnerKind: "VENDOR",
        accountUsername,
        label: `[Vendor] ${vendor.display_name} (${vendor.vendor_id})`,
        keywords: [vendor.display_name, vendor.vendor_id, accountUsername ?? "", "vendor"]
          .filter(Boolean)
          .join(" "),
      });
    }
  }
  if (partnerKindFilter === "ALL" || partnerKindFilter === "COLLABORATOR") {
    for (const ctv of contextData?.collaborators ?? []) {
      if (seen.has(ctv.collaborator_id)) continue;
      seen.add(ctv.collaborator_id);
      const accountUsername = ctv.account_username ?? null;
      list.push({
        id: ctv.collaborator_id,
        displayName: ctv.display_name,
        kindLabel: "CTV",
        partnerKind: "COLLABORATOR",
        accountUsername,
        label: `[CTV] ${ctv.display_name} (${ctv.collaborator_id})`,
        keywords: [ctv.display_name, ctv.collaborator_id, accountUsername ?? "", "ctv"]
          .filter(Boolean)
          .join(" "),
      });
    }
  }
  return list.sort((a, b) => a.displayName.localeCompare(b.displayName, "vi"));
}

/** Keeps the selected partner ID across `Loại đối tác` switches only when it matches the new kind. */
export function shouldKeepMonthlyPartnerForKind(
  contextData: Pick<VendorFinanceActorContextOptionsResponse, "vendors" | "collaborators"> | null,
  selectedPartnerId: string,
  nextKind: VendorFinancePartnerKindFilter,
): boolean {
  if (!selectedPartnerId) return false;
  if (nextKind === "ALL") return true;
  if (!contextData) return false;
  if (nextKind === "VENDOR") {
    return contextData.vendors.some((vendor) => vendor.vendor_id === selectedPartnerId);
  }
  return (contextData.collaborators ?? []).some((ctv) => ctv.collaborator_id === selectedPartnerId);
}

/** Builds `/finance/reports` URL search string for reload persistence. */
export function buildMonthlyReportPageUrlSearch(input: {
  periodMode: "month" | "period" | "custom" | "all";
  month?: string;
  period_id?: string;
  from_date?: string;
  to_date?: string;
  project_id?: string;
  accountant_ref?: string;
  partner_id?: string;
  partner_kind?: VendorFinancePartnerKindFilter;
  tax_type?: VendorFinanceTaxTypeFilter;
  tax_status?: VendorFinanceMonthlyTaxStatusFilter;
  contract_type?: VendorFinanceContractTypeFilter;
  group_by?: VendorFinanceGroupBy;
  include_tax?: boolean;
}): string {
  const sp = new URLSearchParams();
  if (input.periodMode === "all") {
    sp.set("period_mode", "all");
  } else if (input.periodMode === "period" && input.period_id && isUuidString(input.period_id)) {
    sp.set("period_id", input.period_id.toLowerCase());
  } else if (
    input.periodMode === "custom" &&
    input.from_date &&
    input.to_date &&
    /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(input.from_date) &&
    /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(input.to_date)
  ) {
    sp.set("from_date", input.from_date);
    sp.set("to_date", input.to_date);
  } else if (input.periodMode === "month" && input.month) {
    const check = validateUiCalendarMonth(input.month);
    if (check.ok) sp.set("month", check.month);
  }
  if (input.project_id && isCanonicalUiProjectId(input.project_id)) {
    sp.set("projectId", input.project_id);
  }
  if (input.accountant_ref && isUuidString(input.accountant_ref)) {
    sp.set("accountantRef", input.accountant_ref.toLowerCase());
  }
  if (input.partner_id && isCanonicalUiVendorId(input.partner_id)) {
    sp.set("partnerId", input.partner_id);
  }
  if (input.partner_kind && input.partner_kind !== "ALL") {
    sp.set("partnerKind", input.partner_kind);
  }
  if (input.tax_type && input.tax_type !== "all") {
    sp.set("taxType", input.tax_type);
  }
  if (input.tax_status && input.tax_status !== "all") {
    sp.set("taxStatus", input.tax_status);
  }
  if (input.contract_type && input.contract_type !== "all") {
    sp.set("contractType", input.contract_type);
  }
  if (input.group_by && input.group_by !== "project") {
    sp.set("groupBy", input.group_by);
  }
  if (input.include_tax === false) {
    sp.set("includeTax", "0");
  }
  return sp.toString();
}
