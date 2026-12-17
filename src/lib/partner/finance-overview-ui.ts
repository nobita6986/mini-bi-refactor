import type { PartnerFinanceSubLedger } from "./finance-contract.ts";

export type PartnerOverviewBalanceFilter =
  | "all"
  | "nonzero"
  | "payable"
  | "advance"
  | "overdue"
  | "balanced";

export type PartnerOverviewProjectStatusFilter = "all" | "active" | "inactive";

export type PartnerOverviewSortOption =
  | "balance_desc"
  | "overdue_desc"
  | "name_asc";

export type PartnerOverviewFilterOptions = {
  search: string;
  balanceFilter: PartnerOverviewBalanceFilter;
  projectStatus: PartnerOverviewProjectStatusFilter;
  sort: PartnerOverviewSortOption;
};

export type PartnerSubLedgerSummary = {
  payable_minor: string;
  sub_ledger_advance_minor: string;
  overdue_payable_minor: string;
  overdue_entry_count: number;
  total_opening_balance_minor: string;
  total_period_payable_minor: string;
  total_period_paid_minor: string;
  sub_ledger_count: number;
};

const ZERO = BigInt(0);
const VI_COLLATOR = new Intl.Collator("vi");
const LEGACY_BOOK_LABEL = "Sổ tổng chưa phân bổ (lịch sử)";

function normalizeViText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d");
}

function absBig(value: bigint): bigint {
  return value < ZERO ? -value : value;
}

function contractRank(contractType: PartnerFinanceSubLedger["contract_type"]): number {
  if (contractType === "SEASONAL") return 1;
  if (contractType === "OFFICIAL") return 2;
  return 3;
}

function bookDisplayName(book: PartnerFinanceSubLedger): string {
  if (book.ledger_scope === "LEGACY_UNALLOCATED") return LEGACY_BOOK_LABEL;
  return book.project_display_name ?? book.project_id ?? "Sổ dự án";
}

function compareBalanceDesc(
  a: PartnerFinanceSubLedger,
  b: PartnerFinanceSubLedger,
): number {
  const balA = BigInt(a.current_balance_minor);
  const balB = BigInt(b.current_balance_minor);
  const zeroDiff = (balA === ZERO ? 1 : 0) - (balB === ZERO ? 1 : 0);
  if (zeroDiff !== 0) return zeroDiff;

  const overA = BigInt(a.overdue_payable_minor ?? "0");
  const overB = BigInt(b.overdue_payable_minor ?? "0");
  const overFlagDiff = (overA <= ZERO ? 1 : 0) - (overB <= ZERO ? 1 : 0);
  if (overFlagDiff !== 0) return overFlagDiff;

  const absA = absBig(balA);
  const absB = absBig(balB);
  if (absA !== absB) return absB > absA ? 1 : -1;

  const scopeDiff =
    (a.ledger_scope === "PROJECT_ACCOUNTANT" ? 0 : 1) -
    (b.ledger_scope === "PROJECT_ACCOUNTANT" ? 0 : 1);
  if (scopeDiff !== 0) return scopeDiff;

  const nameDiff = VI_COLLATOR.compare(bookDisplayName(a), bookDisplayName(b));
  if (nameDiff !== 0) return nameDiff;

  const ctDiff = contractRank(a.contract_type) - contractRank(b.contract_type);
  if (ctDiff !== 0) return ctDiff;

  return a.book_key.localeCompare(b.book_key);
}

export function filterAndSortPartnerSubLedgers(
  books: readonly PartnerFinanceSubLedger[],
  options: PartnerOverviewFilterOptions,
): PartnerFinanceSubLedger[] {
  const needle = normalizeViText(options.search);
  const filtered = books.filter((book) => {
    if (needle) {
      const haystacks = [bookDisplayName(book), book.project_id ?? ""];
      if (!haystacks.some((h) => normalizeViText(h).includes(needle))) {
        return false;
      }
    }

    const bal = BigInt(book.current_balance_minor);
    const over = BigInt(book.overdue_payable_minor ?? "0");
    switch (options.balanceFilter) {
      case "nonzero":
        if (bal === ZERO) return false;
        break;
      case "payable":
        if (bal <= ZERO) return false;
        break;
      case "advance":
        if (bal >= ZERO) return false;
        break;
      case "overdue":
        if (over <= ZERO && (book.overdue_entry_count ?? 0) <= 0) return false;
        break;
      case "balanced":
        if (bal !== ZERO) return false;
        break;
      case "all":
        break;
    }

    if (options.projectStatus === "active" && !book.project_active) return false;
    if (options.projectStatus === "inactive" && book.project_active) return false;
    return true;
  });

  if (options.sort === "overdue_desc") {
    return filtered.sort((a, b) => {
      const overA = BigInt(a.overdue_payable_minor ?? "0");
      const overB = BigInt(b.overdue_payable_minor ?? "0");
      if (overA !== overB) return overB > overA ? 1 : -1;
      const cntDiff = (b.overdue_entry_count ?? 0) - (a.overdue_entry_count ?? 0);
      if (cntDiff !== 0) return cntDiff;
      return compareBalanceDesc(a, b);
    });
  }

  if (options.sort === "name_asc") {
    return filtered.sort((a, b) => {
      const scopeDiff =
        (a.ledger_scope === "PROJECT_ACCOUNTANT" ? 0 : 1) -
        (b.ledger_scope === "PROJECT_ACCOUNTANT" ? 0 : 1);
      if (scopeDiff !== 0) return scopeDiff;
      const nameDiff = VI_COLLATOR.compare(bookDisplayName(a), bookDisplayName(b));
      if (nameDiff !== 0) return nameDiff;
      const ctDiff = contractRank(a.contract_type) - contractRank(b.contract_type);
      if (ctDiff !== 0) return ctDiff;
      return compareBalanceDesc(a, b);
    });
  }

  return filtered.sort(compareBalanceDesc);
}

export function summarizePartnerSubLedgers(
  books: readonly PartnerFinanceSubLedger[],
): PartnerSubLedgerSummary {
  let payable = ZERO;
  let advance = ZERO;
  let overdue = ZERO;
  let overdueCount = 0;
  let opening = ZERO;
  let periodPayable = ZERO;
  let periodPaid = ZERO;

  for (const book of books) {
    const bal = BigInt(book.current_balance_minor);
    if (bal > ZERO) payable += bal;
    else if (bal < ZERO) advance += -bal;
    overdue += BigInt(book.overdue_payable_minor ?? "0");
    overdueCount += book.overdue_entry_count ?? 0;
    opening += BigInt(book.opening_balance_minor ?? "0");
    periodPayable += BigInt(book.period_payable_minor ?? "0");
    periodPaid += BigInt(book.period_paid_minor ?? "0");
  }

  return {
    payable_minor: payable.toString(),
    sub_ledger_advance_minor: advance.toString(),
    overdue_payable_minor: overdue.toString(),
    overdue_entry_count: overdueCount,
    total_opening_balance_minor: opening.toString(),
    total_period_payable_minor: periodPayable.toString(),
    total_period_paid_minor: periodPaid.toString(),
    sub_ledger_count: books.length,
  };
}
