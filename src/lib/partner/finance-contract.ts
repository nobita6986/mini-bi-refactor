import { isRealCalendarDate } from "../analytics/identity/identity-shared.mjs";
import { isUuid } from "../http/direct-entry-api-guard.ts";
import {
  PARTNER_PROJECT_ID_PATTERN,
  isRecord,
  type ParseResult,
} from "./contract.ts";

export const PARTNER_FINANCE_CONTRACT_TYPES = [
  "SEASONAL",
  "OFFICIAL",
  "UNCLASSIFIED",
] as const;
export type PartnerFinanceContractType =
  (typeof PARTNER_FINANCE_CONTRACT_TYPES)[number];

export const PARTNER_FINANCE_CONTRACT_TYPE_FILTERS = [
  "all",
  ...PARTNER_FINANCE_CONTRACT_TYPES,
] as const;
export type PartnerFinanceContractTypeFilter =
  (typeof PARTNER_FINANCE_CONTRACT_TYPE_FILTERS)[number];

export const PARTNER_FINANCE_TRANSACTION_CATEGORIES = [
  "all",
  "OPENING",
  "OBLIGATION",
  "PAYMENT",
  "ADVANCE",
  "OFFSET",
  "REFUND",
  "ADJUSTMENT",
  "REVERSAL",
] as const;
export type PartnerFinanceTransactionCategoryFilter =
  (typeof PARTNER_FINANCE_TRANSACTION_CATEGORIES)[number];

export type PartnerFinanceTransactionCategory = Exclude<
  PartnerFinanceTransactionCategoryFilter,
  "all"
>;

export const PARTNER_FINANCE_DUE_STATUSES = [
  "PAID",
  "NO_DUE_DATE",
  "UPCOMING",
  "DUE_TODAY",
  "OVERDUE",
] as const;
export type PartnerFinanceDueStatus =
  (typeof PARTNER_FINANCE_DUE_STATUSES)[number];

export const PARTNER_FINANCE_DUE_STATUS_FILTERS = [
  "all",
  ...PARTNER_FINANCE_DUE_STATUSES,
] as const;
export type PartnerFinanceDueStatusFilter =
  (typeof PARTNER_FINANCE_DUE_STATUS_FILTERS)[number];

export type PartnerFinanceTaxType = "VAT" | "TNCN";
export type PartnerFinancePartnerKind = "VENDOR" | "COLLABORATOR";
export type PartnerFinancePeriodStatus = "OPEN" | "CLOSED";

export type PartnerFinanceSafePeriod = {
  period_id: string;
  period_code: string;
  label: string;
  start_date: string;
  end_date: string;
  status: PartnerFinancePeriodStatus;
};

export type PartnerFinanceResolvedPeriodWindow = {
  period_id: string | null;
  period_code: string | null;
  label: string | null;
  start_date: string;
  end_date: string;
  status: PartnerFinancePeriodStatus | null;
  month: string | null;
};

export const PARTNER_FINANCE_OVERVIEW_PERIOD_MODES = [
  "all",
  "current",
  "period",
  "month",
  "custom",
] as const;
export type PartnerFinanceOverviewPeriodMode =
  (typeof PARTNER_FINANCE_OVERVIEW_PERIOD_MODES)[number];

export type PartnerFinanceOverviewPeriodWindow = {
  mode: "all" | "period" | "month" | "custom";
  period_id: string | null;
  period_code: string | null;
  label: string | null;
  start_date: string | null;
  end_date: string | null;
  status: PartnerFinancePeriodStatus | null;
  month: string | null;
};

export type PartnerFinanceBalanceDirection = "PAYABLE" | "ADVANCE" | "BALANCED";

export type PartnerFinanceLedgerScope =
  | "PROJECT_ACCOUNTANT"
  | "LEGACY_UNALLOCATED";

export type PartnerFinanceTransactionLedgerScope =
  | PartnerFinanceLedgerScope
  | "SHARED_ADVANCE";

export type PartnerFinanceTransactionSourceKind =
  | "SUB_LEDGER"
  | "SHARED_ADVANCE";

export const FORBIDDEN_PARTNER_FINANCE_AUTHORITY_QUERY_KEYS = new Set([
  "vendorid",
  "collaboratorid",
  "partnerid",
  "partneraccountid",
  "partnerkind",
  "accountantref",
  "accountantuserid",
  "responsibleaccountantuserid",
  "appuserid",
  "authsubject",
  "actorid",
  "userid",
]);

const FORBIDDEN_FINANCE_OUTPUT_PII_KEYS = new Set([
  "accountant_ref",
  "accountant_user_id",
  "responsible_accountant_display_name",
  "created_by_user_id",
  "auth_subject",
  "app_user_id",
]);

const CALENDAR_MONTH_REGEX = /^([0-9]{4})-(0[1-9]|1[0-2])$/;
const CANONICAL_SIGNED_MONEY_REGEX = /^(?:0|-?[1-9][0-9]*)$/;
const CANONICAL_NON_NEG_MONEY_REGEX = /^(?:0|[1-9][0-9]*)$/;

const SUB_LEDGER_TRANSACTION_TYPES = new Set([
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
]);

const SHARED_ADVANCE_TRANSACTION_TYPES = new Set([
  "ADVANCE_FUNDED",
  "VENDOR_REFUND_RECORDED",
  "REVERSAL",
]);

export function normalizeAuthorityKey(key: string): string {
  return key.replace(/[-_]/g, "").toLowerCase();
}

export function isForbiddenPartnerFinanceAuthorityKey(key: string): boolean {
  return FORBIDDEN_PARTNER_FINANCE_AUTHORITY_QUERY_KEYS.has(
    normalizeAuthorityKey(key),
  );
}

export function validatePartnerFinanceQueryKeys(
  url: URL,
  allowedKeys: ReadonlySet<string>,
): ParseResult<true> {
  const seenCounts = new Map<string, number>();
  for (const key of url.searchParams.keys()) {
    if (isForbiddenPartnerFinanceAuthorityKey(key)) {
      return { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN", status: 400 };
    }
    seenCounts.set(key, (seenCounts.get(key) ?? 0) + 1);
  }
  for (const [key, count] of seenCounts.entries()) {
    if (!allowedKeys.has(key) || count > 1) {
      return { ok: false, code: "PARTNER_INVALID", status: 400 };
    }
  }
  return { ok: true, value: true };
}

function parseOptionalProjectId(
  raw: string | null,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === null) return { ok: true, value: null };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!PARTNER_PROJECT_ID_PATTERN.test(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}

function parseContractTypeFilter(
  raw: string | null,
): PartnerFinanceContractTypeFilter | null {
  if (raw === null) return "all";
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "all") return "all";
  return (PARTNER_FINANCE_CONTRACT_TYPES as readonly string[]).includes(trimmed)
    ? (trimmed as PartnerFinanceContractType)
    : null;
}

function parseOptionalCalendarMonth(
  raw: string | null,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === null) return { ok: true, value: null };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!CALENDAR_MONTH_REGEX.test(trimmed)) return { ok: false };
  const year = Number(trimmed.slice(0, 4));
  if (!Number.isInteger(year) || year < 1970 || year > 2999) {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

function parseOptionalCalendarDate(
  raw: string | null,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === null) return { ok: true, value: null };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!isRealCalendarDate(trimmed)) return { ok: false };
  const year = Number(trimmed.slice(0, 4));
  if (!Number.isInteger(year) || year < 1970 || year > 2999) {
    return { ok: false };
  }
  return { ok: true, value: trimmed };
}

function parseOptionalUuidParam(
  raw: string | null,
): { ok: true; value: string | null } | { ok: false } {
  if (raw === null) return { ok: true, value: null };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  return isUuid(trimmed) ? { ok: true, value: trimmed } : { ok: false };
}

function parseDueStatusFilter(
  raw: string | null,
): PartnerFinanceDueStatus | null | undefined {
  if (raw === null) return null;
  const trimmed = raw.trim().toUpperCase();
  if (trimmed === "" || trimmed === "ALL") return null;
  return (PARTNER_FINANCE_DUE_STATUSES as readonly string[]).includes(trimmed)
    ? (trimmed as PartnerFinanceDueStatus)
    : undefined;
}

function validatePeriodFilterTuple(input: {
  month: string | null;
  period_id: string | null;
  from_date: string | null;
  to_date: string | null;
}): boolean {
  if (
    input.period_id !== null &&
    (input.month !== null || input.from_date !== null || input.to_date !== null)
  ) {
    return false;
  }
  if ((input.from_date !== null) !== (input.to_date !== null)) {
    return false;
  }
  if (
    input.month !== null &&
    (input.from_date !== null || input.to_date !== null)
  ) {
    return false;
  }
  if (input.from_date && input.to_date && input.to_date < input.from_date) {
    return false;
  }
  return true;
}

function parseTransactionCategoryFilter(
  raw: string | null,
): PartnerFinanceTransactionCategoryFilter | null {
  if (raw === null) return "all";
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "all") return "all";
  return (PARTNER_FINANCE_TRANSACTION_CATEGORIES as readonly string[]).includes(
    trimmed,
  )
    ? (trimmed as PartnerFinanceTransactionCategoryFilter)
    : null;
}

function parsePositiveIntQuery(
  raw: string | null,
  defaultValue: number,
  min: number,
  max: number,
): number | null {
  if (raw === null || raw.trim() === "") return defaultValue;
  const trimmed = raw.trim();
  if (!/^\d{1,6}$/.test(trimmed)) return null;
  const num = Number(trimmed);
  return num >= min && num <= max ? num : null;
}

export function getCurrentHcmYearMonth(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "1970";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  return `${year}-${month}`;
}

export type PartnerFinanceOverviewQuery = {
  project_id: string | null;
  contract_type: PartnerFinanceContractTypeFilter;
  period_mode: PartnerFinanceOverviewPeriodMode | null;
  period_id: string | null;
  month: string | null;
  from_date: string | null;
  to_date: string | null;
};

const OVERVIEW_QUERY_KEYS = new Set([
  "project_id",
  "contract_type",
  "period_mode",
  "period_id",
  "month",
  "from_date",
  "to_date",
]);

function parseOptionalOverviewPeriodMode(
  raw: string | null,
): { ok: true; value: PartnerFinanceOverviewPeriodMode | null } | { ok: false } {
  if (raw === null) return { ok: true, value: null };
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "") return { ok: true, value: null };
  return (PARTNER_FINANCE_OVERVIEW_PERIOD_MODES as readonly string[]).includes(
    trimmed,
  )
    ? { ok: true, value: trimmed as PartnerFinanceOverviewPeriodMode }
    : { ok: false };
}

export function parsePartnerFinanceOverviewQuery(
  url: URL,
): ParseResult<PartnerFinanceOverviewQuery> {
  const keyCheck = validatePartnerFinanceQueryKeys(url, OVERVIEW_QUERY_KEYS);
  if (!keyCheck.ok) return keyCheck;

  const projectId = parseOptionalProjectId(url.searchParams.get("project_id"));
  const contractType = parseContractTypeFilter(
    url.searchParams.get("contract_type"),
  );
  const periodMode = parseOptionalOverviewPeriodMode(
    url.searchParams.get("period_mode"),
  );
  const periodId = parseOptionalUuidParam(url.searchParams.get("period_id"));
  const month = parseOptionalCalendarMonth(url.searchParams.get("month"));
  const fromDate = parseOptionalCalendarDate(url.searchParams.get("from_date"));
  const toDate = parseOptionalCalendarDate(url.searchParams.get("to_date"));
  if (
    !projectId.ok ||
    !contractType ||
    !periodMode.ok ||
    !periodId.ok ||
    !month.ok ||
    !fromDate.ok ||
    !toDate.ok ||
    !validatePeriodFilterTuple({
      month: month.value,
      period_id: periodId.value,
      from_date: fromDate.value,
      to_date: toDate.value,
    })
  ) {
    return { ok: false, code: "PARTNER_INVALID", status: 400 };
  }

  const mode = periodMode.value;
  if (
    ((mode === "all" || mode === "current") &&
      (periodId.value !== null ||
        month.value !== null ||
        fromDate.value !== null ||
        toDate.value !== null)) ||
    (mode === "period" && periodId.value === null) ||
    (mode === "month" && month.value === null) ||
    (mode === "custom" && (fromDate.value === null || toDate.value === null))
  ) {
    return { ok: false, code: "PARTNER_INVALID", status: 400 };
  }

  return {
    ok: true,
    value: {
      project_id: projectId.value,
      contract_type: contractType,
      period_mode: mode,
      period_id: periodId.value,
      month: month.value,
      from_date: fromDate.value,
      to_date: toDate.value,
    },
  };
}

export type PartnerFinanceTransactionsQuery = {
  project_id: string | null;
  contract_type: PartnerFinanceContractTypeFilter;
  month: string | null;
  period_id: string | null;
  from_date: string | null;
  to_date: string | null;
  category: PartnerFinanceTransactionCategoryFilter;
  due_status: PartnerFinanceDueStatus | null;
  page: number;
  page_size: number;
};

const TRANSACTIONS_QUERY_KEYS = new Set([
  "project_id",
  "contract_type",
  "month",
  "period_id",
  "from_date",
  "to_date",
  "category",
  "due_status",
  "page",
  "page_size",
]);

export function parsePartnerFinanceTransactionsQuery(
  url: URL,
): ParseResult<PartnerFinanceTransactionsQuery> {
  const keyCheck = validatePartnerFinanceQueryKeys(url, TRANSACTIONS_QUERY_KEYS);
  if (!keyCheck.ok) return keyCheck;

  const projectId = parseOptionalProjectId(url.searchParams.get("project_id"));
  const contractType = parseContractTypeFilter(
    url.searchParams.get("contract_type"),
  );
  const month = parseOptionalCalendarMonth(url.searchParams.get("month"));
  const periodId = parseOptionalUuidParam(url.searchParams.get("period_id"));
  const fromDate = parseOptionalCalendarDate(url.searchParams.get("from_date"));
  const toDate = parseOptionalCalendarDate(url.searchParams.get("to_date"));
  const category = parseTransactionCategoryFilter(
    url.searchParams.get("category"),
  );
  const dueStatus = parseDueStatusFilter(url.searchParams.get("due_status"));
  const page = parsePositiveIntQuery(url.searchParams.get("page"), 1, 1, 1000);
  const page_size = parsePositiveIntQuery(
    url.searchParams.get("page_size"),
    25,
    1,
    100,
  );

  if (
    !projectId.ok ||
    !contractType ||
    !month.ok ||
    !periodId.ok ||
    !fromDate.ok ||
    !toDate.ok ||
    !category ||
    dueStatus === undefined ||
    page === null ||
    page_size === null ||
    !validatePeriodFilterTuple({
      month: month.value,
      period_id: periodId.value,
      from_date: fromDate.value,
      to_date: toDate.value,
    })
  ) {
    return { ok: false, code: "PARTNER_INVALID", status: 400 };
  }

  return {
    ok: true,
    value: {
      project_id: projectId.value,
      contract_type: contractType,
      month: month.value,
      period_id: periodId.value,
      from_date: fromDate.value,
      to_date: toDate.value,
      category,
      due_status: dueStatus,
      page,
      page_size,
    },
  };
}

export type PartnerFinanceMonthlyQuery = {
  month: string | null;
  period_id: string | null;
  from_date: string | null;
  to_date: string | null;
  project_id: string | null;
  contract_type: PartnerFinanceContractTypeFilter;
};

const MONTHLY_QUERY_KEYS = new Set([
  "month",
  "period_id",
  "from_date",
  "to_date",
  "project_id",
  "contract_type",
]);

export function parsePartnerFinanceMonthlyQuery(
  url: URL,
  now: Date = new Date(),
): ParseResult<PartnerFinanceMonthlyQuery> {
  const keyCheck = validatePartnerFinanceQueryKeys(url, MONTHLY_QUERY_KEYS);
  if (!keyCheck.ok) return keyCheck;

  const month = parseOptionalCalendarMonth(url.searchParams.get("month"));
  const periodId = parseOptionalUuidParam(url.searchParams.get("period_id"));
  const fromDate = parseOptionalCalendarDate(url.searchParams.get("from_date"));
  const toDate = parseOptionalCalendarDate(url.searchParams.get("to_date"));
  const projectId = parseOptionalProjectId(url.searchParams.get("project_id"));
  const contractType = parseContractTypeFilter(
    url.searchParams.get("contract_type"),
  );

  if (
    !month.ok ||
    !periodId.ok ||
    !fromDate.ok ||
    !toDate.ok ||
    !projectId.ok ||
    !contractType ||
    !validatePeriodFilterTuple({
      month: month.value,
      period_id: periodId.value,
      from_date: fromDate.value,
      to_date: toDate.value,
    })
  ) {
    return { ok: false, code: "PARTNER_INVALID", status: 400 };
  }

  const resolvedMonth =
    periodId.value === null && fromDate.value === null
      ? (month.value ?? getCurrentHcmYearMonth(now))
      : month.value;

  return {
    ok: true,
    value: {
      month: resolvedMonth,
      period_id: periodId.value,
      from_date: fromDate.value,
      to_date: toDate.value,
      project_id: projectId.value,
      contract_type: contractType,
    },
  };
}

/* ---------- Strict Fail-Closed Output Types & Projections ---------- */

export type PartnerFinanceAvailableProject = {
  project_id: string;
  display_name: string;
  active: boolean;
};

export type PartnerFinancePartnerSummary = {
  partner_kind: PartnerFinancePartnerKind;
  partner_id: string;
  display_name: string;
  tax_type: PartnerFinanceTaxType | null;
};

export type PartnerFinanceSubLedger = {
  book_key: string;
  ledger_scope: PartnerFinanceLedgerScope;
  project_id: string | null;
  project_display_name: string | null;
  project_active: boolean;
  contract_type: PartnerFinanceContractType;
  opening_balance_minor?: string;
  period_payable_minor?: string;
  period_paid_minor?: string;
  period_payment_minor?: string;
  period_advance_offset_minor?: string;
  period_entry_count?: number;
  current_balance_minor: string;
  balance_direction: PartnerFinanceBalanceDirection;
  payable_minor: string;
  advance_minor: string;
  overdue_payable_minor?: string;
  overdue_entry_count?: number;
  entry_count: number;
  has_opening_entry: boolean;
  latest_effective_date: string | null;
};

export type PartnerFinanceOverview = {
  authorization_date: string;
  period_window?: PartnerFinanceOverviewPeriodWindow;
  vendor: {
    vendor_id: string;
    display_name: string;
  };
  partner?: PartnerFinancePartnerSummary;
  filters: {
    project_id: string | null;
    contract_type: PartnerFinanceContractTypeFilter;
  };
  summary: {
    payable_minor: string;
    sub_ledger_advance_minor: string;
    shared_advance_balance_minor: string;
    shared_advance_movement_count: number;
    overdue_payable_minor?: string;
    overdue_entry_count?: number;
    total_opening_balance_minor?: string;
    total_period_payable_minor?: string;
    total_period_paid_minor?: string;
    sub_ledger_count: number;
    has_any_ledger: boolean;
  };
  sub_ledgers: PartnerFinanceSubLedger[];
  available_projects: PartnerFinanceAvailableProject[];
  periods?: PartnerFinanceSafePeriod[];
};

export type PartnerFinanceTransactionItem = {
  transaction_id: string;
  source_kind: PartnerFinanceTransactionSourceKind;
  ledger_scope: PartnerFinanceTransactionLedgerScope;
  effective_date: string;
  due_date?: string | null;
  reference_document_no?: string | null;
  tax_type?: PartnerFinanceTaxType | null;
  remaining_payable_minor?: string | null;
  due_status?: PartnerFinanceDueStatus | null;
  overdue_days?: number | null;
  document_no: string;
  project_id: string | null;
  project_display_name: string | null;
  contract_type: PartnerFinanceContractType | null;
  transaction_type: string;
  transaction_category: PartnerFinanceTransactionCategory;
  amount_minor: string;
  balance_delta_minor: string;
  balance_after_minor: string;
  is_reversed: boolean;
  reversed_document_no: string | null;
  created_at: string;
};

export type PartnerFinanceTransactionsPage = {
  filters: {
    project_id: string | null;
    contract_type: PartnerFinanceContractTypeFilter;
    month: string | null;
    period_id?: string | null;
    from_date?: string | null;
    to_date?: string | null;
    category: PartnerFinanceTransactionCategoryFilter;
    due_status?: PartnerFinanceDueStatus | null;
  };
  pagination: {
    page: number;
    page_size: number;
    total_count: number;
    total_pages: number;
  };
  items: PartnerFinanceTransactionItem[];
};

export type PartnerFinanceMonthlyReportRow = {
  book_key: string;
  project_id: string;
  project_display_name: string;
  project_active: boolean;
  contract_type: PartnerFinanceContractType;
  balance_before_month_minor: string;
  opening_payable_in_month_minor: string;
  opening_advance_in_month_minor: string;
  opening_payable_minor: string;
  opening_advance_minor: string;
  obligations_in_month_minor: string;
  paid_in_month_minor: string;
  advanced_in_month_minor: string;
  advance_offset_in_month_minor: string;
  paid_and_advanced_in_month_minor: string;
  net_change_in_month_minor: string;
  closing_balance_minor: string;
  closing_direction: PartnerFinanceBalanceDirection;
  closing_payable_minor: string;
  closing_advance_minor: string;
  overdue_payable_minor?: string;
  overdue_entry_count?: number;
  current_balance_minor: string;
  in_month_entry_count: number;
  total_entry_count: number;
};

export type PartnerFinanceMonthlyLegacyRow = {
  balance_before_month_minor: string;
  obligations_in_month_minor: string;
  paid_and_advanced_in_month_minor: string;
  closing_balance_minor: string;
  closing_direction: PartnerFinanceBalanceDirection;
  overdue_payable_minor?: string;
  overdue_entry_count?: number;
  in_month_entry_count: number;
};

export type PartnerFinanceMonthlyReport = {
  authorization_date: string;
  vendor: {
    vendor_id: string;
    display_name: string;
  };
  partner?: PartnerFinancePartnerSummary;
  period?: PartnerFinanceResolvedPeriodWindow;
  filters: {
    month: string | null;
    period_id?: string | null;
    from_date?: string | null;
    to_date?: string | null;
    project_id: string | null;
    contract_type: PartnerFinanceContractTypeFilter;
  };
  totals: {
    sub_ledger_count: number;
    balance_before_month_payable_minor: string;
    balance_before_month_advance_minor: string;
    opening_payable_in_month_minor: string;
    opening_advance_in_month_minor: string;
    opening_payable_minor: string;
    opening_advance_minor: string;
    obligations_in_month_minor: string;
    paid_in_month_minor: string;
    advanced_in_month_minor: string;
    advance_offset_in_month_minor: string;
    paid_and_advanced_in_month_minor: string;
    closing_payable_minor: string;
    closing_advance_minor: string;
    overdue_payable_minor?: string;
    overdue_entry_count?: number;
  };
  rows: PartnerFinanceMonthlyReportRow[];
  legacy_rows: PartnerFinanceMonthlyLegacyRow[];
};

function hasExactKeys(
  obj: Record<string, unknown>,
  expectedKeys: readonly string[],
): boolean {
  const keys = Object.keys(obj);
  if (keys.length !== expectedKeys.length) return false;
  return expectedKeys.every((key) => Object.hasOwn(obj, key));
}

function hasRequiredAndOptionalKeysOnly(
  obj: Record<string, unknown>,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
): boolean {
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  return (
    requiredKeys.every((key) => Object.hasOwn(obj, key)) &&
    Object.keys(obj).every((key) => allowed.has(key))
  );
}

export function containsForbiddenFinancePiiKey(value: unknown): boolean {
  const seen = new Set<object>();
  const visit = (current: unknown): boolean => {
    if (Array.isArray(current)) {
      if (seen.has(current)) return false;
      seen.add(current);
      return current.some((item) => visit(item));
    }
    if (!isRecord(current)) return false;
    if (seen.has(current)) return false;
    seen.add(current);
    for (const [key, child] of Object.entries(current)) {
      if (FORBIDDEN_FINANCE_OUTPUT_PII_KEYS.has(key.toLowerCase())) {
        return true;
      }
      if (visit(child)) return true;
    }
    return false;
  };
  return visit(value);
}

function nonEmptyStr(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

function nullableStr(v: unknown): string | null | undefined {
  return v === null ? null : typeof v === "string" ? v : undefined;
}

function nullableNonEmptyStr(v: unknown): string | null | undefined {
  if (v === null) return null;
  return nonEmptyStr(v) ?? undefined;
}

function nonNegInt(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function posInt(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 1 ? v : null;
}

function calendarDateStr(v: unknown): string | null {
  return typeof v === "string" && isRealCalendarDate(v) ? v : null;
}

function nullableCalendarDateStr(v: unknown): string | null | undefined {
  if (v === null) return null;
  return calendarDateStr(v) ?? undefined;
}

function calendarMonthStr(v: unknown): string | null {
  if (typeof v !== "string" || !CALENDAR_MONTH_REGEX.test(v)) return null;
  const year = Number(v.slice(0, 4));
  return Number.isInteger(year) && year >= 1970 && year <= 2999 ? v : null;
}

function canonicalSignedMoneyStr(v: unknown): string | null {
  return typeof v === "string" && CANONICAL_SIGNED_MONEY_REGEX.test(v)
    ? v
    : null;
}

function canonicalNonNegMoneyStr(v: unknown): string | null {
  return typeof v === "string" && CANONICAL_NON_NEG_MONEY_REGEX.test(v)
    ? v
    : null;
}

function contractTypeVal(v: unknown): PartnerFinanceContractType | null {
  return typeof v === "string" &&
    (PARTNER_FINANCE_CONTRACT_TYPES as readonly string[]).includes(v)
    ? (v as PartnerFinanceContractType)
    : null;
}

function contractTypeFilterVal(
  v: unknown,
): PartnerFinanceContractTypeFilter | null {
  return typeof v === "string" &&
    (PARTNER_FINANCE_CONTRACT_TYPE_FILTERS as readonly string[]).includes(v)
    ? (v as PartnerFinanceContractTypeFilter)
    : null;
}

function balanceDirectionVal(v: unknown): PartnerFinanceBalanceDirection | null {
  return v === "PAYABLE" || v === "ADVANCE" || v === "BALANCED" ? v : null;
}

function ledgerScopeVal(v: unknown): PartnerFinanceLedgerScope | null {
  return v === "PROJECT_ACCOUNTANT" || v === "LEGACY_UNALLOCATED" ? v : null;
}

function nullableTaxTypeVal(v: unknown): PartnerFinanceTaxType | null | undefined {
  if (v === null) return null;
  if (v === "VAT" || v === "TNCN") return v;
  return undefined;
}

function nullableDueStatusVal(
  v: unknown,
): PartnerFinanceDueStatus | null | undefined {
  if (v === null) return null;
  return typeof v === "string" &&
    (PARTNER_FINANCE_DUE_STATUSES as readonly string[]).includes(v)
    ? (v as PartnerFinanceDueStatus)
    : undefined;
}

function periodStatusVal(v: unknown): PartnerFinancePeriodStatus | null {
  return v === "OPEN" || v === "CLOSED" ? v : null;
}

function projectPartnerSummary(
  raw: unknown,
): PartnerFinancePartnerSummary | null {
  if (
    !isRecord(raw) ||
    !hasExactKeys(raw, ["partner_kind", "partner_id", "display_name", "tax_type"])
  ) {
    return null;
  }
  const partner_kind: PartnerFinancePartnerKind | null =
    raw.partner_kind === "VENDOR" || raw.partner_kind === "COLLABORATOR"
      ? raw.partner_kind
      : null;
  const partner_id = nonEmptyStr(raw.partner_id);
  const tax_type = nullableTaxTypeVal(raw.tax_type);
  if (
    !partner_kind ||
    !partner_id ||
    typeof raw.display_name !== "string" ||
    tax_type === undefined
  ) {
    return null;
  }
  return {
    partner_kind,
    partner_id,
    display_name: raw.display_name,
    tax_type,
  };
}

function projectSafePeriods(
  raw: unknown,
): PartnerFinanceSafePeriod[] | null {
  if (!Array.isArray(raw)) return null;
  const out: PartnerFinanceSafePeriod[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      !hasExactKeys(item, [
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
    const period_code = nonEmptyStr(item.period_code);
    const label = nonEmptyStr(item.label);
    const start_date = calendarDateStr(item.start_date);
    const end_date = calendarDateStr(item.end_date);
    const status = periodStatusVal(item.status);
    if (
      !isUuid(item.period_id) ||
      !period_code ||
      !label ||
      !start_date ||
      !end_date ||
      !status
    ) {
      return null;
    }
    out.push({
      period_id: item.period_id,
      period_code,
      label,
      start_date,
      end_date,
      status,
    });
  }
  return out;
}

function projectResolvedPeriodWindow(
  raw: unknown,
): PartnerFinanceResolvedPeriodWindow | null {
  if (
    !isRecord(raw) ||
    !hasExactKeys(raw, [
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
  const period_id = raw.period_id === null ? null : isUuid(raw.period_id) ? raw.period_id : undefined;
  const period_code = nullableNonEmptyStr(raw.period_code);
  const label = nullableNonEmptyStr(raw.label);
  const start_date = calendarDateStr(raw.start_date);
  const end_date = calendarDateStr(raw.end_date);
  const status = raw.status === null ? null : periodStatusVal(raw.status) ?? undefined;
  const month = raw.month === null ? null : calendarMonthStr(raw.month) ?? undefined;
  if (
    period_id === undefined ||
    period_code === undefined ||
    label === undefined ||
    !start_date ||
    !end_date ||
    status === undefined ||
    month === undefined
  ) {
    return null;
  }
  return {
    period_id,
    period_code,
    label,
    start_date,
    end_date,
    status,
    month,
  };
}

function projectVendorSummary(
  raw: unknown,
): { vendor_id: string; display_name: string } | null {
  if (!isRecord(raw) || !hasExactKeys(raw, ["vendor_id", "display_name"])) {
    return null;
  }
  const vendor_id = nonEmptyStr(raw.vendor_id);
  if (!vendor_id || typeof raw.display_name !== "string") return null;
  return { vendor_id, display_name: raw.display_name };
}

function projectAvailableProjects(
  raw: unknown,
): PartnerFinanceAvailableProject[] | null {
  if (!Array.isArray(raw)) return null;
  const out: PartnerFinanceAvailableProject[] = [];
  for (const item of raw) {
    if (
      !isRecord(item) ||
      !hasExactKeys(item, ["project_id", "display_name", "active"])
    ) {
      return null;
    }
    const project_id = nonEmptyStr(item.project_id);
    if (
      !project_id ||
      typeof item.display_name !== "string" ||
      typeof item.active !== "boolean"
    ) {
      return null;
    }
    out.push({
      project_id,
      display_name: item.display_name,
      active: item.active,
    });
  }
  return out;
}

function projectOverviewPeriodWindow(
  raw: unknown,
): PartnerFinanceOverviewPeriodWindow | null {
  if (
    !isRecord(raw) ||
    !hasExactKeys(raw, [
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
    raw.mode === "all" ||
    raw.mode === "period" ||
    raw.mode === "month" ||
    raw.mode === "custom"
      ? raw.mode
      : null;
  const period_id =
    raw.period_id === null ? null : isUuid(raw.period_id) ? raw.period_id : undefined;
  const period_code = nullableNonEmptyStr(raw.period_code);
  const label = nullableNonEmptyStr(raw.label);
  const start_date = nullableCalendarDateStr(raw.start_date);
  const end_date = nullableCalendarDateStr(raw.end_date);
  const status =
    raw.status === null ? null : (periodStatusVal(raw.status) ?? undefined);
  const month =
    raw.month === null ? null : (calendarMonthStr(raw.month) ?? undefined);
  if (
    !mode ||
    period_id === undefined ||
    period_code === undefined ||
    label === undefined ||
    start_date === undefined ||
    end_date === undefined ||
    status === undefined ||
    month === undefined
  ) {
    return null;
  }
  return { mode, period_id, period_code, label, start_date, end_date, status, month };
}

export function projectPartnerFinanceOverview(
  raw: unknown,
): PartnerFinanceOverview | null {
  if (containsForbiddenFinancePiiKey(raw)) return null;
  if (
    !isRecord(raw) ||
    !hasRequiredAndOptionalKeysOnly(
      raw,
      [
        "authorization_date",
        "vendor",
        "filters",
        "summary",
        "sub_ledgers",
        "available_projects",
      ],
      ["partner", "periods", "period_window"],
    )
  ) {
    return null;
  }

  const authorization_date = calendarDateStr(raw.authorization_date);
  const vendor = projectVendorSummary(raw.vendor);
  if (!authorization_date || !vendor) return null;

  let period_window: PartnerFinanceOverviewPeriodWindow | undefined;
  if (Object.hasOwn(raw, "period_window")) {
    const parsedWindow = projectOverviewPeriodWindow(raw.period_window);
    if (!parsedWindow) return null;
    period_window = parsedWindow;
  }

  let partner: PartnerFinancePartnerSummary | undefined;
  if (Object.hasOwn(raw, "partner")) {
    const parsedPartner = projectPartnerSummary(raw.partner);
    if (!parsedPartner) return null;
    partner = parsedPartner;
  }

  let periods: PartnerFinanceSafePeriod[] | undefined;
  if (Object.hasOwn(raw, "periods")) {
    const parsedPeriods = projectSafePeriods(raw.periods);
    if (!parsedPeriods) return null;
    periods = parsedPeriods;
  }

  if (
    !isRecord(raw.filters) ||
    !hasExactKeys(raw.filters, ["project_id", "contract_type"])
  ) {
    return null;
  }
  const filterProjectId = nullableNonEmptyStr(raw.filters.project_id);
  const filterContractType = contractTypeFilterVal(raw.filters.contract_type);
  if (filterProjectId === undefined || !filterContractType) return null;

  if (
    !isRecord(raw.summary) ||
    !hasRequiredAndOptionalKeysOnly(
      raw.summary,
      [
        "payable_minor",
        "sub_ledger_advance_minor",
        "shared_advance_balance_minor",
        "shared_advance_movement_count",
        "sub_ledger_count",
        "has_any_ledger",
      ],
      [
        "overdue_payable_minor",
        "overdue_entry_count",
        "total_opening_balance_minor",
        "total_period_payable_minor",
        "total_period_paid_minor",
      ],
    )
  ) {
    return null;
  }
  const payable_minor = canonicalNonNegMoneyStr(raw.summary.payable_minor);
  const sub_ledger_advance_minor = canonicalNonNegMoneyStr(
    raw.summary.sub_ledger_advance_minor,
  );
  const shared_advance_balance_minor = canonicalSignedMoneyStr(
    raw.summary.shared_advance_balance_minor,
  );
  const shared_advance_movement_count = nonNegInt(
    raw.summary.shared_advance_movement_count,
  );
  const sub_ledger_count = nonNegInt(raw.summary.sub_ledger_count);
  const hasSummaryOverduePayable = Object.hasOwn(
    raw.summary,
    "overdue_payable_minor",
  );
  const summaryOverduePayable = hasSummaryOverduePayable
    ? canonicalNonNegMoneyStr(raw.summary.overdue_payable_minor)
    : null;
  const hasSummaryOverdueCount = Object.hasOwn(
    raw.summary,
    "overdue_entry_count",
  );
  const summaryOverdueCount = hasSummaryOverdueCount
    ? nonNegInt(raw.summary.overdue_entry_count)
    : null;
  const hasSummaryOpening = Object.hasOwn(
    raw.summary,
    "total_opening_balance_minor",
  );
  const summaryOpening = hasSummaryOpening
    ? canonicalSignedMoneyStr(raw.summary.total_opening_balance_minor)
    : null;
  const hasSummaryPeriodPayable = Object.hasOwn(
    raw.summary,
    "total_period_payable_minor",
  );
  const summaryPeriodPayable = hasSummaryPeriodPayable
    ? canonicalSignedMoneyStr(raw.summary.total_period_payable_minor)
    : null;
  const hasSummaryPeriodPaid = Object.hasOwn(
    raw.summary,
    "total_period_paid_minor",
  );
  const summaryPeriodPaid = hasSummaryPeriodPaid
    ? canonicalSignedMoneyStr(raw.summary.total_period_paid_minor)
    : null;
  if (
    !payable_minor ||
    !sub_ledger_advance_minor ||
    !shared_advance_balance_minor ||
    shared_advance_movement_count === null ||
    sub_ledger_count === null ||
    typeof raw.summary.has_any_ledger !== "boolean" ||
    (hasSummaryOverduePayable && !summaryOverduePayable) ||
    (hasSummaryOverdueCount && summaryOverdueCount === null) ||
    (hasSummaryOpening && !summaryOpening) ||
    (hasSummaryPeriodPayable && !summaryPeriodPayable) ||
    (hasSummaryPeriodPaid && !summaryPeriodPaid)
  ) {
    return null;
  }

  if (!Array.isArray(raw.sub_ledgers)) return null;
  const sub_ledgers: PartnerFinanceSubLedger[] = [];
  for (const row of raw.sub_ledgers) {
    if (
      !isRecord(row) ||
      !hasRequiredAndOptionalKeysOnly(
        row,
        [
          "book_key",
          "ledger_scope",
          "project_id",
          "project_display_name",
          "project_active",
          "contract_type",
          "current_balance_minor",
          "balance_direction",
          "payable_minor",
          "advance_minor",
          "entry_count",
          "has_opening_entry",
          "latest_effective_date",
        ],
        [
          "overdue_payable_minor",
          "overdue_entry_count",
          "opening_balance_minor",
          "period_payable_minor",
          "period_paid_minor",
          "period_payment_minor",
          "period_advance_offset_minor",
          "period_entry_count",
        ],
      )
    ) {
      return null;
    }
    const book_key = nonEmptyStr(row.book_key);
    const ledger_scope = ledgerScopeVal(row.ledger_scope);
    const project_id = nullableNonEmptyStr(row.project_id);
    const project_display_name = nullableStr(row.project_display_name);
    const contract_type = contractTypeVal(row.contract_type);
    const current_balance_minor = canonicalSignedMoneyStr(
      row.current_balance_minor,
    );
    const balance_direction = balanceDirectionVal(row.balance_direction);
    const rowPayable = canonicalNonNegMoneyStr(row.payable_minor);
    const rowAdvance = canonicalNonNegMoneyStr(row.advance_minor);
    const entry_count = nonNegInt(row.entry_count);
    const latest_effective_date = nullableCalendarDateStr(
      row.latest_effective_date,
    );
    const hasRowOverduePayable = Object.hasOwn(row, "overdue_payable_minor");
    const rowOverduePayable = hasRowOverduePayable
      ? canonicalNonNegMoneyStr(row.overdue_payable_minor)
      : null;
    const hasRowOverdueCount = Object.hasOwn(row, "overdue_entry_count");
    const rowOverdueCount = hasRowOverdueCount
      ? nonNegInt(row.overdue_entry_count)
      : null;
    const hasRowOpening = Object.hasOwn(row, "opening_balance_minor");
    const rowOpening = hasRowOpening
      ? canonicalSignedMoneyStr(row.opening_balance_minor)
      : null;
    const hasRowPeriodPayable = Object.hasOwn(row, "period_payable_minor");
    const rowPeriodPayable = hasRowPeriodPayable
      ? canonicalSignedMoneyStr(row.period_payable_minor)
      : null;
    const hasRowPeriodPaid = Object.hasOwn(row, "period_paid_minor");
    const rowPeriodPaid = hasRowPeriodPaid
      ? canonicalSignedMoneyStr(row.period_paid_minor)
      : null;
    const hasRowPeriodPayment = Object.hasOwn(row, "period_payment_minor");
    const rowPeriodPayment = hasRowPeriodPayment
      ? canonicalSignedMoneyStr(row.period_payment_minor)
      : null;
    const hasRowPeriodOffset = Object.hasOwn(row, "period_advance_offset_minor");
    const rowPeriodOffset = hasRowPeriodOffset
      ? canonicalSignedMoneyStr(row.period_advance_offset_minor)
      : null;
    const hasRowPeriodEntryCount = Object.hasOwn(row, "period_entry_count");
    const rowPeriodEntryCount = hasRowPeriodEntryCount
      ? nonNegInt(row.period_entry_count)
      : null;
    if (
      !book_key ||
      !ledger_scope ||
      project_id === undefined ||
      project_display_name === undefined ||
      typeof row.project_active !== "boolean" ||
      !contract_type ||
      !current_balance_minor ||
      !balance_direction ||
      !rowPayable ||
      !rowAdvance ||
      entry_count === null ||
      typeof row.has_opening_entry !== "boolean" ||
      latest_effective_date === undefined ||
      (hasRowOverduePayable && !rowOverduePayable) ||
      (hasRowOverdueCount && rowOverdueCount === null) ||
      (hasRowOpening && !rowOpening) ||
      (hasRowPeriodPayable && !rowPeriodPayable) ||
      (hasRowPeriodPaid && !rowPeriodPaid) ||
      (hasRowPeriodPayment && !rowPeriodPayment) ||
      (hasRowPeriodOffset && !rowPeriodOffset) ||
      (hasRowPeriodEntryCount && rowPeriodEntryCount === null)
    ) {
      return null;
    }
    sub_ledgers.push({
      book_key,
      ledger_scope,
      project_id,
      project_display_name,
      project_active: row.project_active,
      contract_type,
      ...(hasRowOpening && rowOpening ? { opening_balance_minor: rowOpening } : {}),
      ...(hasRowPeriodPayable && rowPeriodPayable
        ? { period_payable_minor: rowPeriodPayable }
        : {}),
      ...(hasRowPeriodPaid && rowPeriodPaid ? { period_paid_minor: rowPeriodPaid } : {}),
      ...(hasRowPeriodPayment && rowPeriodPayment
        ? { period_payment_minor: rowPeriodPayment }
        : {}),
      ...(hasRowPeriodOffset && rowPeriodOffset
        ? { period_advance_offset_minor: rowPeriodOffset }
        : {}),
      ...(hasRowPeriodEntryCount && rowPeriodEntryCount !== null
        ? { period_entry_count: rowPeriodEntryCount }
        : {}),
      current_balance_minor,
      balance_direction,
      payable_minor: rowPayable,
      advance_minor: rowAdvance,
      ...(summaryOverduePayable || hasRowOverduePayable
        ? { overdue_payable_minor: rowOverduePayable ?? "0" }
        : {}),
      ...(summaryOverdueCount !== null || hasRowOverdueCount
        ? { overdue_entry_count: rowOverdueCount ?? 0 }
        : {}),
      entry_count,
      has_opening_entry: row.has_opening_entry,
      latest_effective_date,
    });
  }

  const available_projects = projectAvailableProjects(raw.available_projects);
  if (!available_projects) return null;

  return {
    authorization_date,
    ...(period_window ? { period_window } : {}),
    vendor,
    ...(partner ? { partner } : {}),
    filters: {
      project_id: filterProjectId,
      contract_type: filterContractType,
    },
    summary: {
      payable_minor,
      sub_ledger_advance_minor,
      shared_advance_balance_minor,
      shared_advance_movement_count,
      ...(hasSummaryOverduePayable && summaryOverduePayable
        ? { overdue_payable_minor: summaryOverduePayable }
        : {}),
      ...(hasSummaryOverdueCount && summaryOverdueCount !== null
        ? { overdue_entry_count: summaryOverdueCount }
        : {}),
      ...(hasSummaryOpening && summaryOpening
        ? { total_opening_balance_minor: summaryOpening }
        : {}),
      ...(hasSummaryPeriodPayable && summaryPeriodPayable
        ? { total_period_payable_minor: summaryPeriodPayable }
        : {}),
      ...(hasSummaryPeriodPaid && summaryPeriodPaid
        ? { total_period_paid_minor: summaryPeriodPaid }
        : {}),
      sub_ledger_count,
      has_any_ledger: raw.summary.has_any_ledger,
    },
    sub_ledgers,
    available_projects,
    ...(periods ? { periods } : {}),
  };
}

export function projectPartnerFinanceTransactions(
  raw: unknown,
): PartnerFinanceTransactionsPage | null {
  if (containsForbiddenFinancePiiKey(raw)) return null;
  if (
    !isRecord(raw) ||
    !hasExactKeys(raw, ["filters", "pagination", "items"])
  ) {
    return null;
  }

  if (
    !isRecord(raw.filters) ||
    !hasRequiredAndOptionalKeysOnly(
      raw.filters,
      ["project_id", "contract_type", "month", "category"],
      ["period_id", "from_date", "to_date", "due_status"],
    )
  ) {
    return null;
  }
  const filterProjectId = nullableNonEmptyStr(raw.filters.project_id);
  const filterContractType = contractTypeFilterVal(raw.filters.contract_type);
  const filterMonth =
    raw.filters.month === null ? null : calendarMonthStr(raw.filters.month);
  const hasFilterPeriodId = Object.hasOwn(raw.filters, "period_id");
  const filterPeriodId = hasFilterPeriodId
    ? raw.filters.period_id === null
      ? null
      : isUuid(raw.filters.period_id)
        ? raw.filters.period_id
        : undefined
    : undefined;
  const hasFilterFromDate = Object.hasOwn(raw.filters, "from_date");
  const filterFromDate = hasFilterFromDate
    ? nullableCalendarDateStr(raw.filters.from_date)
    : undefined;
  const hasFilterToDate = Object.hasOwn(raw.filters, "to_date");
  const filterToDate = hasFilterToDate
    ? nullableCalendarDateStr(raw.filters.to_date)
    : undefined;
  const hasFilterDueStatus = Object.hasOwn(raw.filters, "due_status");
  const filterDueStatus = hasFilterDueStatus
    ? nullableDueStatusVal(raw.filters.due_status)
    : undefined;
  const filterCategory =
    typeof raw.filters.category === "string" &&
    (PARTNER_FINANCE_TRANSACTION_CATEGORIES as readonly string[]).includes(
      raw.filters.category,
    )
      ? (raw.filters.category as PartnerFinanceTransactionCategoryFilter)
      : null;
  if (
    filterProjectId === undefined ||
    !filterContractType ||
    (raw.filters.month !== null && filterMonth === null) ||
    (hasFilterPeriodId && filterPeriodId === undefined) ||
    (hasFilterFromDate && filterFromDate === undefined) ||
    (hasFilterToDate && filterToDate === undefined) ||
    (hasFilterDueStatus && filterDueStatus === undefined) ||
    !filterCategory
  ) {
    return null;
  }

  if (
    !isRecord(raw.pagination) ||
    !hasExactKeys(raw.pagination, [
      "page",
      "page_size",
      "total_count",
      "total_pages",
    ])
  ) {
    return null;
  }
  const page = posInt(raw.pagination.page);
  const page_size = posInt(raw.pagination.page_size);
  const total_count = nonNegInt(raw.pagination.total_count);
  const total_pages = nonNegInt(raw.pagination.total_pages);
  if (
    page === null ||
    page_size === null ||
    total_count === null ||
    total_pages === null ||
    !Array.isArray(raw.items)
  ) {
    return null;
  }

  const items: PartnerFinanceTransactionItem[] = [];
  for (const item of raw.items) {
    if (
      !isRecord(item) ||
      !hasRequiredAndOptionalKeysOnly(
        item,
        [
          "transaction_id",
          "source_kind",
          "ledger_scope",
          "effective_date",
          "document_no",
          "project_id",
          "project_display_name",
          "contract_type",
          "transaction_type",
          "transaction_category",
          "amount_minor",
          "balance_delta_minor",
          "balance_after_minor",
          "is_reversed",
          "reversed_document_no",
          "created_at",
        ],
        [
          "due_date",
          "reference_document_no",
          "tax_type",
          "remaining_payable_minor",
          "due_status",
          "overdue_days",
        ],
      )
    ) {
      return null;
    }

    const source_kind: PartnerFinanceTransactionSourceKind | null =
      item.source_kind === "SUB_LEDGER" || item.source_kind === "SHARED_ADVANCE"
        ? item.source_kind
        : null;
    const ledger_scope: PartnerFinanceTransactionLedgerScope | null =
      item.ledger_scope === "PROJECT_ACCOUNTANT" ||
      item.ledger_scope === "LEGACY_UNALLOCATED" ||
      item.ledger_scope === "SHARED_ADVANCE"
        ? item.ledger_scope
        : null;
    const effective_date = calendarDateStr(item.effective_date);
    const hasDueDate = Object.hasOwn(item, "due_date");
    const due_date = hasDueDate ? nullableCalendarDateStr(item.due_date) : undefined;
    const hasRefDoc = Object.hasOwn(item, "reference_document_no");
    const reference_document_no = hasRefDoc
      ? nullableNonEmptyStr(item.reference_document_no)
      : undefined;
    const hasTaxType = Object.hasOwn(item, "tax_type");
    const tax_type = hasTaxType ? nullableTaxTypeVal(item.tax_type) : undefined;
    const hasRemaining = Object.hasOwn(item, "remaining_payable_minor");
    const remaining_payable_minor = hasRemaining
      ? item.remaining_payable_minor === null
        ? null
        : canonicalNonNegMoneyStr(item.remaining_payable_minor) ?? undefined
      : undefined;
    const hasDueStatus = Object.hasOwn(item, "due_status");
    const due_status = hasDueStatus
      ? nullableDueStatusVal(item.due_status)
      : undefined;
    const hasOverdueDays = Object.hasOwn(item, "overdue_days");
    const overdue_days = hasOverdueDays
      ? item.overdue_days === null
        ? null
        : nonNegInt(item.overdue_days) ?? undefined
      : undefined;
    const document_no = nonEmptyStr(item.document_no);
    const project_id = nullableNonEmptyStr(item.project_id);
    const project_display_name = nullableStr(item.project_display_name);
    const contract_type =
      item.contract_type === null ? null : contractTypeVal(item.contract_type);
    const transaction_type = nonEmptyStr(item.transaction_type);
    const transaction_category =
      typeof item.transaction_category === "string" &&
      item.transaction_category !== "all" &&
      (PARTNER_FINANCE_TRANSACTION_CATEGORIES as readonly string[]).includes(
        item.transaction_category,
      )
        ? (item.transaction_category as PartnerFinanceTransactionCategory)
        : null;
    const amount_minor = canonicalNonNegMoneyStr(item.amount_minor);
    const balance_delta_minor = canonicalSignedMoneyStr(
      item.balance_delta_minor,
    );
    const balance_after_minor = canonicalSignedMoneyStr(
      item.balance_after_minor,
    );
    const reversed_document_no = nullableNonEmptyStr(item.reversed_document_no);
    const created_at = nonEmptyStr(item.created_at);

    if (
      !isUuid(item.transaction_id) ||
      !source_kind ||
      !ledger_scope ||
      !effective_date ||
      (hasDueDate && due_date === undefined) ||
      (hasRefDoc && reference_document_no === undefined) ||
      (hasTaxType && tax_type === undefined) ||
      (hasRemaining && remaining_payable_minor === undefined) ||
      (hasDueStatus && due_status === undefined) ||
      (hasOverdueDays && overdue_days === undefined) ||
      !document_no ||
      project_id === undefined ||
      project_display_name === undefined ||
      (item.contract_type !== null && contract_type === null) ||
      !transaction_type ||
      !transaction_category ||
      !amount_minor ||
      !balance_delta_minor ||
      !balance_after_minor ||
      typeof item.is_reversed !== "boolean" ||
      reversed_document_no === undefined ||
      !created_at
    ) {
      return null;
    }

    if (
      source_kind === "SUB_LEDGER" &&
      (ledger_scope === "SHARED_ADVANCE" ||
        !SUB_LEDGER_TRANSACTION_TYPES.has(transaction_type) ||
        contract_type === null)
    ) {
      return null;
    }
    if (
      source_kind === "SHARED_ADVANCE" &&
      (ledger_scope !== "SHARED_ADVANCE" ||
        !SHARED_ADVANCE_TRANSACTION_TYPES.has(transaction_type))
    ) {
      return null;
    }

    items.push({
      transaction_id: item.transaction_id,
      source_kind,
      ledger_scope,
      effective_date,
      ...(hasDueDate ? { due_date } : {}),
      ...(hasRefDoc ? { reference_document_no } : {}),
      ...(hasTaxType ? { tax_type } : {}),
      ...(hasRemaining ? { remaining_payable_minor } : {}),
      ...(hasDueStatus ? { due_status } : {}),
      ...(hasOverdueDays ? { overdue_days } : {}),
      document_no,
      project_id,
      project_display_name,
      contract_type,
      transaction_type,
      transaction_category,
      amount_minor,
      balance_delta_minor,
      balance_after_minor,
      is_reversed: item.is_reversed,
      reversed_document_no,
      created_at,
    });
  }

  return {
    filters: {
      project_id: filterProjectId,
      contract_type: filterContractType,
      month: filterMonth,
      ...(hasFilterPeriodId ? { period_id: filterPeriodId } : {}),
      ...(hasFilterFromDate ? { from_date: filterFromDate } : {}),
      ...(hasFilterToDate ? { to_date: filterToDate } : {}),
      category: filterCategory,
      ...(hasFilterDueStatus ? { due_status: filterDueStatus } : {}),
    },
    pagination: {
      page,
      page_size,
      total_count,
      total_pages,
    },
    items,
  };
}

export function projectPartnerFinanceMonthlyReport(
  raw: unknown,
): PartnerFinanceMonthlyReport | null {
  if (containsForbiddenFinancePiiKey(raw)) return null;
  if (
    !isRecord(raw) ||
    !hasRequiredAndOptionalKeysOnly(
      raw,
      [
        "authorization_date",
        "vendor",
        "filters",
        "totals",
        "rows",
        "legacy_rows",
      ],
      ["partner", "period"],
    )
  ) {
    return null;
  }

  const authorization_date = calendarDateStr(raw.authorization_date);
  const vendor = projectVendorSummary(raw.vendor);
  if (!authorization_date || !vendor) return null;

  let partner: PartnerFinancePartnerSummary | undefined;
  if (Object.hasOwn(raw, "partner")) {
    const parsedPartner = projectPartnerSummary(raw.partner);
    if (!parsedPartner) return null;
    partner = parsedPartner;
  }

  let period: PartnerFinanceResolvedPeriodWindow | undefined;
  if (Object.hasOwn(raw, "period")) {
    const parsedPeriod = projectResolvedPeriodWindow(raw.period);
    if (!parsedPeriod) return null;
    period = parsedPeriod;
  }

  if (
    !isRecord(raw.filters) ||
    !hasRequiredAndOptionalKeysOnly(
      raw.filters,
      ["month", "project_id", "contract_type"],
      ["period_id", "from_date", "to_date"],
    )
  ) {
    return null;
  }
  const filterMonth =
    raw.filters.month === null ? null : calendarMonthStr(raw.filters.month);
  const hasFilterPeriodId = Object.hasOwn(raw.filters, "period_id");
  const filterPeriodId = hasFilterPeriodId
    ? raw.filters.period_id === null
      ? null
      : isUuid(raw.filters.period_id)
        ? raw.filters.period_id
        : undefined
    : undefined;
  const hasFilterFromDate = Object.hasOwn(raw.filters, "from_date");
  const filterFromDate = hasFilterFromDate
    ? nullableCalendarDateStr(raw.filters.from_date)
    : undefined;
  const hasFilterToDate = Object.hasOwn(raw.filters, "to_date");
  const filterToDate = hasFilterToDate
    ? nullableCalendarDateStr(raw.filters.to_date)
    : undefined;
  const filterProjectId = nullableNonEmptyStr(raw.filters.project_id);
  const filterContractType = contractTypeFilterVal(raw.filters.contract_type);
  if (
    (raw.filters.month !== null && !filterMonth) ||
    (hasFilterPeriodId && filterPeriodId === undefined) ||
    (hasFilterFromDate && filterFromDate === undefined) ||
    (hasFilterToDate && filterToDate === undefined) ||
    filterProjectId === undefined ||
    !filterContractType
  ) {
    return null;
  }

  const t = raw.totals;
  if (
    !isRecord(t) ||
    !hasRequiredAndOptionalKeysOnly(
      t,
      [
        "sub_ledger_count",
        "balance_before_month_payable_minor",
        "balance_before_month_advance_minor",
        "opening_payable_in_month_minor",
        "opening_advance_in_month_minor",
        "opening_payable_minor",
        "opening_advance_minor",
        "obligations_in_month_minor",
        "paid_in_month_minor",
        "advanced_in_month_minor",
        "advance_offset_in_month_minor",
        "paid_and_advanced_in_month_minor",
        "closing_payable_minor",
        "closing_advance_minor",
      ],
      ["overdue_payable_minor", "overdue_entry_count"],
    )
  ) {
    return null;
  }
  const sub_ledger_count = nonNegInt(t.sub_ledger_count);
  const balance_before_month_payable_minor = canonicalNonNegMoneyStr(
    t.balance_before_month_payable_minor,
  );
  const balance_before_month_advance_minor = canonicalNonNegMoneyStr(
    t.balance_before_month_advance_minor,
  );
  const opening_payable_in_month_minor = canonicalNonNegMoneyStr(
    t.opening_payable_in_month_minor,
  );
  const opening_advance_in_month_minor = canonicalNonNegMoneyStr(
    t.opening_advance_in_month_minor,
  );
  const opening_payable_minor = canonicalNonNegMoneyStr(
    t.opening_payable_minor,
  );
  const opening_advance_minor = canonicalNonNegMoneyStr(
    t.opening_advance_minor,
  );
  const obligations_in_month_minor = canonicalNonNegMoneyStr(
    t.obligations_in_month_minor,
  );
  const paid_in_month_minor = canonicalNonNegMoneyStr(t.paid_in_month_minor);
  const advanced_in_month_minor = canonicalNonNegMoneyStr(
    t.advanced_in_month_minor,
  );
  const advance_offset_in_month_minor = canonicalNonNegMoneyStr(
    t.advance_offset_in_month_minor,
  );
  const paid_and_advanced_in_month_minor = canonicalNonNegMoneyStr(
    t.paid_and_advanced_in_month_minor,
  );
  const closing_payable_minor = canonicalNonNegMoneyStr(
    t.closing_payable_minor,
  );
  const closing_advance_minor = canonicalNonNegMoneyStr(
    t.closing_advance_minor,
  );
  const hasTotalsOverduePayable = Object.hasOwn(t, "overdue_payable_minor");
  const totalsOverduePayable = hasTotalsOverduePayable
    ? canonicalNonNegMoneyStr(t.overdue_payable_minor)
    : null;
  const hasTotalsOverdueCount = Object.hasOwn(t, "overdue_entry_count");
  const totalsOverdueCount = hasTotalsOverdueCount
    ? nonNegInt(t.overdue_entry_count)
    : null;
  if (
    sub_ledger_count === null ||
    !balance_before_month_payable_minor ||
    !balance_before_month_advance_minor ||
    !opening_payable_in_month_minor ||
    !opening_advance_in_month_minor ||
    !opening_payable_minor ||
    !opening_advance_minor ||
    !obligations_in_month_minor ||
    !paid_in_month_minor ||
    !advanced_in_month_minor ||
    !advance_offset_in_month_minor ||
    !paid_and_advanced_in_month_minor ||
    !closing_payable_minor ||
    !closing_advance_minor ||
    (hasTotalsOverduePayable && !totalsOverduePayable) ||
    (hasTotalsOverdueCount && totalsOverdueCount === null) ||
    !Array.isArray(raw.rows) ||
    !Array.isArray(raw.legacy_rows)
  ) {
    return null;
  }

  const rows: PartnerFinanceMonthlyReportRow[] = [];
  for (const row of raw.rows) {
    if (
      !isRecord(row) ||
      !hasRequiredAndOptionalKeysOnly(
        row,
        [
          "book_key",
          "project_id",
          "project_display_name",
          "project_active",
          "contract_type",
          "balance_before_month_minor",
          "opening_payable_in_month_minor",
          "opening_advance_in_month_minor",
          "opening_payable_minor",
          "opening_advance_minor",
          "obligations_in_month_minor",
          "paid_in_month_minor",
          "advanced_in_month_minor",
          "advance_offset_in_month_minor",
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
        ["overdue_payable_minor", "overdue_entry_count"],
      )
    ) {
      return null;
    }
    const book_key = nonEmptyStr(row.book_key);
    const project_id = nonEmptyStr(row.project_id);
    const contract_type = contractTypeVal(row.contract_type);
    const balance_before_month_minor = canonicalSignedMoneyStr(
      row.balance_before_month_minor,
    );
    const rOpeningPayableInMonth = canonicalNonNegMoneyStr(
      row.opening_payable_in_month_minor,
    );
    const rOpeningAdvanceInMonth = canonicalNonNegMoneyStr(
      row.opening_advance_in_month_minor,
    );
    const rOpeningPayable = canonicalNonNegMoneyStr(row.opening_payable_minor);
    const rOpeningAdvance = canonicalNonNegMoneyStr(row.opening_advance_minor);
    const rObligations = canonicalNonNegMoneyStr(
      row.obligations_in_month_minor,
    );
    const rPaid = canonicalNonNegMoneyStr(row.paid_in_month_minor);
    const rAdvanced = canonicalNonNegMoneyStr(row.advanced_in_month_minor);
    const rAdvanceOffset = canonicalNonNegMoneyStr(
      row.advance_offset_in_month_minor,
    );
    const rPaidAndAdvanced = canonicalNonNegMoneyStr(
      row.paid_and_advanced_in_month_minor,
    );
    const net_change_in_month_minor = canonicalSignedMoneyStr(
      row.net_change_in_month_minor,
    );
    const closing_balance_minor = canonicalSignedMoneyStr(
      row.closing_balance_minor,
    );
    const closing_direction = balanceDirectionVal(row.closing_direction);
    const rClosingPayable = canonicalNonNegMoneyStr(row.closing_payable_minor);
    const rClosingAdvance = canonicalNonNegMoneyStr(row.closing_advance_minor);
    const hasRowOverduePayable = Object.hasOwn(row, "overdue_payable_minor");
    const rOverduePayable = hasRowOverduePayable
      ? canonicalNonNegMoneyStr(row.overdue_payable_minor)
      : null;
    const hasRowOverdueCount = Object.hasOwn(row, "overdue_entry_count");
    const rOverdueCount = hasRowOverdueCount
      ? nonNegInt(row.overdue_entry_count)
      : null;
    const current_balance_minor = canonicalSignedMoneyStr(
      row.current_balance_minor,
    );
    const in_month_entry_count = nonNegInt(row.in_month_entry_count);
    const total_entry_count = nonNegInt(row.total_entry_count);

    if (
      !book_key ||
      !project_id ||
      typeof row.project_display_name !== "string" ||
      typeof row.project_active !== "boolean" ||
      !contract_type ||
      !balance_before_month_minor ||
      !rOpeningPayableInMonth ||
      !rOpeningAdvanceInMonth ||
      !rOpeningPayable ||
      !rOpeningAdvance ||
      !rObligations ||
      !rPaid ||
      !rAdvanced ||
      !rAdvanceOffset ||
      !rPaidAndAdvanced ||
      !net_change_in_month_minor ||
      !closing_balance_minor ||
      !closing_direction ||
      !rClosingPayable ||
      !rClosingAdvance ||
      (hasRowOverduePayable && !rOverduePayable) ||
      (hasRowOverdueCount && rOverdueCount === null) ||
      !current_balance_minor ||
      in_month_entry_count === null ||
      total_entry_count === null
    ) {
      return null;
    }

    rows.push({
      book_key,
      project_id,
      project_display_name: row.project_display_name,
      project_active: row.project_active,
      contract_type,
      balance_before_month_minor,
      opening_payable_in_month_minor: rOpeningPayableInMonth,
      opening_advance_in_month_minor: rOpeningAdvanceInMonth,
      opening_payable_minor: rOpeningPayable,
      opening_advance_minor: rOpeningAdvance,
      obligations_in_month_minor: rObligations,
      paid_in_month_minor: rPaid,
      advanced_in_month_minor: rAdvanced,
      advance_offset_in_month_minor: rAdvanceOffset,
      paid_and_advanced_in_month_minor: rPaidAndAdvanced,
      net_change_in_month_minor,
      closing_balance_minor,
      closing_direction,
      closing_payable_minor: rClosingPayable,
      closing_advance_minor: rClosingAdvance,
      ...(hasRowOverduePayable && rOverduePayable
        ? { overdue_payable_minor: rOverduePayable }
        : {}),
      ...(hasRowOverdueCount && rOverdueCount !== null
        ? { overdue_entry_count: rOverdueCount }
        : {}),
      current_balance_minor,
      in_month_entry_count,
      total_entry_count,
    });
  }

  const legacy_rows: PartnerFinanceMonthlyLegacyRow[] = [];
  for (const lrow of raw.legacy_rows) {
    if (
      !isRecord(lrow) ||
      !hasRequiredAndOptionalKeysOnly(
        lrow,
        [
          "balance_before_month_minor",
          "obligations_in_month_minor",
          "paid_and_advanced_in_month_minor",
          "closing_balance_minor",
          "closing_direction",
          "in_month_entry_count",
        ],
        ["overdue_payable_minor", "overdue_entry_count"],
      )
    ) {
      return null;
    }
    const balance_before_month_minor = canonicalSignedMoneyStr(
      lrow.balance_before_month_minor,
    );
    const lObligations = canonicalNonNegMoneyStr(
      lrow.obligations_in_month_minor,
    );
    const lPaidAndAdvanced = canonicalNonNegMoneyStr(
      lrow.paid_and_advanced_in_month_minor,
    );
    const closing_balance_minor = canonicalSignedMoneyStr(
      lrow.closing_balance_minor,
    );
    const closing_direction = balanceDirectionVal(lrow.closing_direction);
    const hasLegacyOverduePayable = Object.hasOwn(lrow, "overdue_payable_minor");
    const lOverduePayable = hasLegacyOverduePayable
      ? canonicalNonNegMoneyStr(lrow.overdue_payable_minor)
      : null;
    const hasLegacyOverdueCount = Object.hasOwn(lrow, "overdue_entry_count");
    const lOverdueCount = hasLegacyOverdueCount
      ? nonNegInt(lrow.overdue_entry_count)
      : null;
    const in_month_entry_count = nonNegInt(lrow.in_month_entry_count);

    if (
      !balance_before_month_minor ||
      !lObligations ||
      !lPaidAndAdvanced ||
      !closing_balance_minor ||
      !closing_direction ||
      (hasLegacyOverduePayable && !lOverduePayable) ||
      (hasLegacyOverdueCount && lOverdueCount === null) ||
      in_month_entry_count === null
    ) {
      return null;
    }

    legacy_rows.push({
      balance_before_month_minor,
      obligations_in_month_minor: lObligations,
      paid_and_advanced_in_month_minor: lPaidAndAdvanced,
      closing_balance_minor,
      closing_direction,
      ...(hasLegacyOverduePayable && lOverduePayable
        ? { overdue_payable_minor: lOverduePayable }
        : {}),
      ...(hasLegacyOverdueCount && lOverdueCount !== null
        ? { overdue_entry_count: lOverdueCount }
        : {}),
      in_month_entry_count,
    });
  }

  return {
    authorization_date,
    vendor,
    ...(partner ? { partner } : {}),
    ...(period ? { period } : {}),
    filters: {
      month: filterMonth,
      ...(hasFilterPeriodId ? { period_id: filterPeriodId } : {}),
      ...(hasFilterFromDate ? { from_date: filterFromDate } : {}),
      ...(hasFilterToDate ? { to_date: filterToDate } : {}),
      project_id: filterProjectId,
      contract_type: filterContractType,
    },
    totals: {
      sub_ledger_count,
      balance_before_month_payable_minor,
      balance_before_month_advance_minor,
      opening_payable_in_month_minor,
      opening_advance_in_month_minor,
      opening_payable_minor,
      opening_advance_minor,
      obligations_in_month_minor,
      paid_in_month_minor,
      advanced_in_month_minor,
      advance_offset_in_month_minor,
      paid_and_advanced_in_month_minor,
      closing_payable_minor,
      closing_advance_minor,
      ...(hasTotalsOverduePayable && totalsOverduePayable
        ? { overdue_payable_minor: totalsOverduePayable }
        : {}),
      ...(hasTotalsOverdueCount && totalsOverdueCount !== null
        ? { overdue_entry_count: totalsOverdueCount }
        : {}),
    },
    rows,
    legacy_rows,
  };
}
