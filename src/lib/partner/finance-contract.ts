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
};

const OVERVIEW_QUERY_KEYS = new Set(["project_id", "contract_type"]);

export function parsePartnerFinanceOverviewQuery(
  url: URL,
): ParseResult<PartnerFinanceOverviewQuery> {
  const keyCheck = validatePartnerFinanceQueryKeys(url, OVERVIEW_QUERY_KEYS);
  if (!keyCheck.ok) return keyCheck;

  const projectId = parseOptionalProjectId(url.searchParams.get("project_id"));
  const contractType = parseContractTypeFilter(
    url.searchParams.get("contract_type"),
  );
  if (!projectId.ok || !contractType) {
    return { ok: false, code: "PARTNER_INVALID", status: 400 };
  }

  return {
    ok: true,
    value: {
      project_id: projectId.value,
      contract_type: contractType,
    },
  };
}

export type PartnerFinanceTransactionsQuery = {
  project_id: string | null;
  contract_type: PartnerFinanceContractTypeFilter;
  month: string | null;
  category: PartnerFinanceTransactionCategoryFilter;
  page: number;
  page_size: number;
};

const TRANSACTIONS_QUERY_KEYS = new Set([
  "project_id",
  "contract_type",
  "month",
  "category",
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
  const category = parseTransactionCategoryFilter(
    url.searchParams.get("category"),
  );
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
    !category ||
    page === null ||
    page_size === null
  ) {
    return { ok: false, code: "PARTNER_INVALID", status: 400 };
  }

  return {
    ok: true,
    value: {
      project_id: projectId.value,
      contract_type: contractType,
      month: month.value,
      category,
      page,
      page_size,
    },
  };
}

export type PartnerFinanceMonthlyQuery = {
  month: string;
  project_id: string | null;
  contract_type: PartnerFinanceContractTypeFilter;
};

const MONTHLY_QUERY_KEYS = new Set(["month", "project_id", "contract_type"]);

export function parsePartnerFinanceMonthlyQuery(
  url: URL,
  now: Date = new Date(),
): ParseResult<PartnerFinanceMonthlyQuery> {
  const keyCheck = validatePartnerFinanceQueryKeys(url, MONTHLY_QUERY_KEYS);
  if (!keyCheck.ok) return keyCheck;

  const month = parseOptionalCalendarMonth(url.searchParams.get("month"));
  const projectId = parseOptionalProjectId(url.searchParams.get("project_id"));
  const contractType = parseContractTypeFilter(
    url.searchParams.get("contract_type"),
  );

  if (!month.ok || !projectId.ok || !contractType) {
    return { ok: false, code: "PARTNER_INVALID", status: 400 };
  }

  return {
    ok: true,
    value: {
      month: month.value ?? getCurrentHcmYearMonth(now),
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

export type PartnerFinanceSubLedger = {
  book_key: string;
  ledger_scope: PartnerFinanceLedgerScope;
  project_id: string | null;
  project_display_name: string | null;
  project_active: boolean;
  contract_type: PartnerFinanceContractType;
  current_balance_minor: string;
  balance_direction: PartnerFinanceBalanceDirection;
  payable_minor: string;
  advance_minor: string;
  entry_count: number;
  has_opening_entry: boolean;
  latest_effective_date: string | null;
};

export type PartnerFinanceOverview = {
  authorization_date: string;
  vendor: {
    vendor_id: string;
    display_name: string;
  };
  filters: {
    project_id: string | null;
    contract_type: PartnerFinanceContractTypeFilter;
  };
  summary: {
    payable_minor: string;
    sub_ledger_advance_minor: string;
    shared_advance_balance_minor: string;
    shared_advance_movement_count: number;
    sub_ledger_count: number;
    has_any_ledger: boolean;
  };
  sub_ledgers: PartnerFinanceSubLedger[];
  available_projects: PartnerFinanceAvailableProject[];
};

export type PartnerFinanceTransactionItem = {
  transaction_id: string;
  source_kind: PartnerFinanceTransactionSourceKind;
  ledger_scope: PartnerFinanceTransactionLedgerScope;
  effective_date: string;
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
    category: PartnerFinanceTransactionCategoryFilter;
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
  in_month_entry_count: number;
};

export type PartnerFinanceMonthlyReport = {
  authorization_date: string;
  vendor: {
    vendor_id: string;
    display_name: string;
  };
  filters: {
    month: string;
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

export function projectPartnerFinanceOverview(
  raw: unknown,
): PartnerFinanceOverview | null {
  if (containsForbiddenFinancePiiKey(raw)) return null;
  if (
    !isRecord(raw) ||
    !hasExactKeys(raw, [
      "authorization_date",
      "vendor",
      "filters",
      "summary",
      "sub_ledgers",
      "available_projects",
    ])
  ) {
    return null;
  }

  const authorization_date = calendarDateStr(raw.authorization_date);
  const vendor = projectVendorSummary(raw.vendor);
  if (!authorization_date || !vendor) return null;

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
    !hasExactKeys(raw.summary, [
      "payable_minor",
      "sub_ledger_advance_minor",
      "shared_advance_balance_minor",
      "shared_advance_movement_count",
      "sub_ledger_count",
      "has_any_ledger",
    ])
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
  if (
    !payable_minor ||
    !sub_ledger_advance_minor ||
    !shared_advance_balance_minor ||
    shared_advance_movement_count === null ||
    sub_ledger_count === null ||
    typeof raw.summary.has_any_ledger !== "boolean"
  ) {
    return null;
  }

  if (!Array.isArray(raw.sub_ledgers)) return null;
  const sub_ledgers: PartnerFinanceSubLedger[] = [];
  for (const row of raw.sub_ledgers) {
    if (
      !isRecord(row) ||
      !hasExactKeys(row, [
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
      ])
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
      latest_effective_date === undefined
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
      current_balance_minor,
      balance_direction,
      payable_minor: rowPayable,
      advance_minor: rowAdvance,
      entry_count,
      has_opening_entry: row.has_opening_entry,
      latest_effective_date,
    });
  }

  const available_projects = projectAvailableProjects(raw.available_projects);
  if (!available_projects) return null;

  return {
    authorization_date,
    vendor,
    filters: {
      project_id: filterProjectId,
      contract_type: filterContractType,
    },
    summary: {
      payable_minor,
      sub_ledger_advance_minor,
      shared_advance_balance_minor,
      shared_advance_movement_count,
      sub_ledger_count,
      has_any_ledger: raw.summary.has_any_ledger,
    },
    sub_ledgers,
    available_projects,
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
    !hasExactKeys(raw.filters, ["project_id", "contract_type", "month", "category"])
  ) {
    return null;
  }
  const filterProjectId = nullableNonEmptyStr(raw.filters.project_id);
  const filterContractType = contractTypeFilterVal(raw.filters.contract_type);
  const filterMonth =
    raw.filters.month === null ? null : calendarMonthStr(raw.filters.month);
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
      !hasExactKeys(item, [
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
      ])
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
      category: filterCategory,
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
    !hasExactKeys(raw, [
      "authorization_date",
      "vendor",
      "filters",
      "totals",
      "rows",
      "legacy_rows",
    ])
  ) {
    return null;
  }

  const authorization_date = calendarDateStr(raw.authorization_date);
  const vendor = projectVendorSummary(raw.vendor);
  if (!authorization_date || !vendor) return null;

  if (
    !isRecord(raw.filters) ||
    !hasExactKeys(raw.filters, ["month", "project_id", "contract_type"])
  ) {
    return null;
  }
  const filterMonth = calendarMonthStr(raw.filters.month);
  const filterProjectId = nullableNonEmptyStr(raw.filters.project_id);
  const filterContractType = contractTypeFilterVal(raw.filters.contract_type);
  if (!filterMonth || filterProjectId === undefined || !filterContractType) {
    return null;
  }

  const t = raw.totals;
  if (
    !isRecord(t) ||
    !hasExactKeys(t, [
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
    ])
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
    !Array.isArray(raw.rows) ||
    !Array.isArray(raw.legacy_rows)
  ) {
    return null;
  }

  const rows: PartnerFinanceMonthlyReportRow[] = [];
  for (const row of raw.rows) {
    if (
      !isRecord(row) ||
      !hasExactKeys(row, [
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
      ])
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
      current_balance_minor,
      in_month_entry_count,
      total_entry_count,
    });
  }

  const legacy_rows: PartnerFinanceMonthlyLegacyRow[] = [];
  for (const lrow of raw.legacy_rows) {
    if (
      !isRecord(lrow) ||
      !hasExactKeys(lrow, [
        "balance_before_month_minor",
        "obligations_in_month_minor",
        "paid_and_advanced_in_month_minor",
        "closing_balance_minor",
        "closing_direction",
        "in_month_entry_count",
      ])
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
    const in_month_entry_count = nonNegInt(lrow.in_month_entry_count);

    if (
      !balance_before_month_minor ||
      !lObligations ||
      !lPaidAndAdvanced ||
      !closing_balance_minor ||
      !closing_direction ||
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
      in_month_entry_count,
    });
  }

  return {
    authorization_date,
    vendor,
    filters: {
      month: filterMonth,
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
    },
    rows,
    legacy_rows,
  };
}
