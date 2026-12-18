import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import ExcelJS from "exceljs";
import { VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI } from "./vendor-finance-contract.ts";
import {
  VENDOR_FINANCE_EXPORT_COLUMNS,
  VENDOR_FINANCE_EXPORT_PROJECT_COLUMNS,
  VENDOR_FINANCE_EXPORT_PROJECTS_WORKSHEET_NAME,
  VENDOR_FINANCE_EXPORT_WORKSHEET_NAME,
  VENDOR_FINANCE_EXPORT_XLSX_CONTENT_TYPE,
  VENDOR_FINANCE_MONTHLY_DETAIL_EXPORT_COLUMNS,
  VENDOR_FINANCE_MONTHLY_DETAIL_SHEET_NAME,
  VENDOR_FINANCE_MONTHLY_NON_PROJECT_SHEET_NAME,
  VENDOR_FINANCE_MONTHLY_PARTNER_SUMMARY_SHEET_NAME,
  VENDOR_FINANCE_MONTHLY_PERIOD_TAX_SHEET_NAME,
  VENDOR_FINANCE_MONTHLY_PROJECT_SUMMARY_SHEET_NAME,
  VENDOR_FINANCE_MONTHLY_SUMMARY_EXPORT_COLUMNS,
  VENDOR_FINANCE_MONTHLY_SUMMARY_SHEET_NAME,
  buildVendorFinanceExportXlsx,
  buildVendorFinanceMonthlyReportExportXlsx,
  buildVendorFinanceProjectExportXlsx,
  vendorFinanceMonthlyReportExportFilename,
} from "./vendor-finance-xlsx.ts";
import {
  MAX_VENDOR_FINANCE_MUTATION_JSON_BYTES,
  handleGetDownloadVendorFinanceEvidence,
  handleGetExportVendorFinanceMonthlyReport,
  handleGetExportVendorFinanceVendors,
  handleGetProjectAccountantsAdmin,
  handleGetVendorFinanceAccountingPeriods,
  handleGetVendorFinanceContext,
  handleGetVendorFinanceEntries,
  handleGetVendorFinanceEntriesBatchTemplate,
  handleGetVendorFinanceMonthlyReport,
  handleGetVendorFinanceSingleEntry,
  handleGetVendorFinanceTaxLedgerItems,
  handleGetVendorFinanceVendorDetail,
  handleGetVendorFinanceVendors,
  handleGetVendorReconciliations,
  handleGetVendorSharedAdvanceMovements,
  handlePostApplyVendorSharedAdvanceOffset,
  handlePostAssignProjectAccountantAdmin,
  handlePostClassifyVendorSubLedger,
  handlePostCloseAccountingPeriod,
  handlePostCreateAccountingPeriod,
  handlePostDeleteAccountingPeriod,
  handlePostEndProjectAccountantAdmin,
  handlePostFinalizeVendorFinanceEvidence,
  handlePostFundVendorSharedAdvance,
  handlePostPreviewVendorFinanceEntriesBatch,
  handlePostRecordVendorPaymentWithOffset,
  handlePostRecordVendorRefund,
  handlePostRecordVendorFinanceEntriesBatch,
  handlePostReopenAccountingPeriod,
  handlePostReserveVendorFinanceEvidence,
  handlePostReverseVendorFinanceEntry,
  handlePostReverseVendorFinanceTaxSettlement,
  handlePostReverseVendorSharedAdvanceMovement,
  handlePostSettleVendorFinanceTaxEntries,
  handlePostUpdateAccountingPeriod,
  handlePostUpdatePartnerTaxType,
  handlePostUpdateVendorFinanceEntryTax,
  handlePostVendorFinanceEntry,
  handlePostVendorReconciliation,
} from "./vendor-finance-api.ts";
import { createVendorFinanceRepository } from "./vendor-finance-repository.ts";

const HOST = "bi.local";
const ORIGIN = `https://${HOST}`;
const SAME_ORIGIN_POST_HEADERS = Object.freeze({
  host: HOST,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
});

const AUTH_ID = "10000000-0000-4000-8000-000000000001";
const APP_ID = "20000000-0000-4000-8000-000000000001";
const ACC_A_ID = "21000000-0000-4000-8000-000000000001";
const ENTRY_ID = "30000000-0000-4000-8000-000000000001";
const REV_ENTRY_ID = "30000000-0000-4000-8000-000000000002";
const REC_ID = "40000000-0000-4000-8000-000000000001";
const BATCH_ID = "50000000-0000-4000-8000-000000000001";
const EV_ID_1 = "60000000-0000-4000-8000-000000000001";
const EV_ID_2 = "60000000-0000-4000-8000-000000000002";
const IDEM_1 = "70000000-0000-4000-8000-000000000001";
const IDEM_2 = "70000000-0000-4000-8000-000000000002";
const IDEM_3 = "70000000-0000-4000-8000-000000000003";
const ASGN_ID = "80000000-0000-4000-8000-000000000001";
const PERIOD_ID = "90000000-0000-4000-8000-000000000001";
const PROJECT_ID = "PRJ_NORTH";

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x00,
  0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);
const VALID_PNG_SHA = createHash("sha256").update(VALID_PNG).digest("hex");

const EXPECTED_ROUTE_METHODS = Object.freeze({
  "src/app/api/vendor-finance/context/route.ts": {
    GET: "handleGetVendorFinanceContext",
  },
  "src/app/api/vendor-finance/vendors/route.ts": {
    GET: "handleGetVendorFinanceVendors",
  },
  "src/app/api/vendor-finance/vendors/export/route.ts": {
    GET: "handleGetExportVendorFinanceVendors",
  },
  "src/app/api/vendor-finance/vendors/[vendorId]/route.ts": {
    GET: "handleGetVendorFinanceVendorDetail",
  },
  "src/app/api/vendor-finance/vendors/[vendorId]/entries/route.ts": {
    GET: "handleGetVendorFinanceEntries",
    POST: "handlePostVendorFinanceEntry",
  },
  "src/app/api/vendor-finance/vendors/[vendorId]/reconciliations/route.ts": {
    GET: "handleGetVendorReconciliations",
    POST: "handlePostVendorReconciliation",
  },
  "src/app/api/vendor-finance/vendors/[vendorId]/classify-contract-type/route.ts": {
    POST: "handlePostClassifyVendorSubLedger",
  },
  "src/app/api/vendor-finance/vendors/[vendorId]/tax-type/route.ts": {
    POST: "handlePostUpdatePartnerTaxType",
  },
  "src/app/api/vendor-finance/vendors/[vendorId]/shared-advances/route.ts": {
    GET: "handleGetVendorSharedAdvanceMovements",
  },
  "src/app/api/vendor-finance/vendors/[vendorId]/shared-advances/fund/route.ts": {
    POST: "handlePostFundVendorSharedAdvance",
  },
  "src/app/api/vendor-finance/vendors/[vendorId]/shared-advances/refund/route.ts": {
    POST: "handlePostRecordVendorRefund",
  },
  "src/app/api/vendor-finance/vendors/[vendorId]/shared-advances/apply-offset/route.ts": {
    POST: "handlePostApplyVendorSharedAdvanceOffset",
  },
  "src/app/api/vendor-finance/vendors/[vendorId]/shared-advances/settle-with-offset/route.ts": {
    POST: "handlePostRecordVendorPaymentWithOffset",
  },
  "src/app/api/vendor-finance/shared-advances/[movementId]/reverse/route.ts": {
    POST: "handlePostReverseVendorSharedAdvanceMovement",
  },
  "src/app/api/vendor-finance/entries/[entryId]/route.ts": {
    GET: "handleGetVendorFinanceSingleEntry",
  },
  "src/app/api/vendor-finance/entries/[entryId]/reverse/route.ts": {
    POST: "handlePostReverseVendorFinanceEntry",
  },
  "src/app/api/vendor-finance/entries/[entryId]/tax/route.ts": {
    POST: "handlePostUpdateVendorFinanceEntryTax",
  },
  "src/app/api/vendor-finance/tax-settlements/route.ts": {
    GET: "handleGetVendorFinanceTaxLedgerItems",
    POST: "handlePostSettleVendorFinanceTaxEntries",
  },
  "src/app/api/vendor-finance/tax-settlements/[settlementId]/reverse/route.ts": {
    POST: "handlePostReverseVendorFinanceTaxSettlement",
  },
  "src/app/api/vendor-finance/entries/batch/route.ts": {
    POST: "handlePostRecordVendorFinanceEntriesBatch",
  },
  "src/app/api/vendor-finance/entries/batch/preview/route.ts": {
    POST: "handlePostPreviewVendorFinanceEntriesBatch",
  },
  "src/app/api/vendor-finance/entries/batch/template/route.ts": {
    GET: "handleGetVendorFinanceEntriesBatchTemplate",
  },
  "src/app/api/vendor-finance/periods/route.ts": {
    GET: "handleGetVendorFinanceAccountingPeriods",
    POST: "handlePostCreateAccountingPeriod",
  },
  "src/app/api/vendor-finance/periods/[periodId]/close/route.ts": {
    POST: "handlePostCloseAccountingPeriod",
  },
  "src/app/api/vendor-finance/periods/[periodId]/reopen/route.ts": {
    POST: "handlePostReopenAccountingPeriod",
  },
  "src/app/api/vendor-finance/periods/[periodId]/update/route.ts": {
    POST: "handlePostUpdateAccountingPeriod",
  },
  "src/app/api/vendor-finance/periods/[periodId]/delete/route.ts": {
    POST: "handlePostDeleteAccountingPeriod",
  },
  "src/app/api/vendor-finance/reports/monthly/route.ts": {
    GET: "handleGetVendorFinanceMonthlyReport",
  },
  "src/app/api/vendor-finance/reports/monthly/export/route.ts": {
    GET: "handleGetExportVendorFinanceMonthlyReport",
  },
  "src/app/api/vendor-finance/admin/project-accountants/route.ts": {
    GET: "handleGetProjectAccountantsAdmin",
    POST: "handlePostAssignProjectAccountantAdmin",
  },
  "src/app/api/vendor-finance/admin/project-accountants/[assignmentId]/end/route.ts": {
    POST: "handlePostEndProjectAccountantAdmin",
  },
  "src/app/api/vendor-finance/evidence/reserve/route.ts": {
    POST: "handlePostReserveVendorFinanceEvidence",
  },
  "src/app/api/vendor-finance/evidence/[evidenceId]/finalize/route.ts": {
    POST: "handlePostFinalizeVendorFinanceEvidence",
  },
  "src/app/api/vendor-finance/evidence/[evidenceId]/download/route.ts": {
    GET: "handleGetDownloadVendorFinanceEvidence",
  },
});

const FULL_ADMIN_CAPS = [
  "entry_admin",
  "recruiter_master_manage",
  "team_master_manage",
];

function makeSession({
  unauthenticated = false,
  enabled = true,
  capabilities = FULL_ADMIN_CAPS,
  scopes = [{ kind: "all" }],
} = {}) {
  if (unauthenticated) {
    return {
      actor: { ok: false, reason: "UNAUTHENTICATED" },
    };
  }
  const effective_grants = [];
  for (const cap of capabilities) {
    for (const scope of scopes) {
      if (scope.kind === "all") {
        effective_grants.push({
          capability: cap,
          scope_kind: "ALL",
          scope_id: null,
          source_type: "LEGACY_BRIDGE",
        });
      } else if (scope.kind === "team") {
        effective_grants.push({
          capability: cap,
          scope_kind: "CONTEXT_TEAM",
          scope_id: scope.team_id ?? scope.id ?? scope.reference ?? null,
          source_type: "LEGACY_BRIDGE",
        });
      } else if (scope.kind === "own") {
        effective_grants.push({
          capability: cap,
          scope_kind: "OWN",
          scope_id: null,
          source_type: "LEGACY_BRIDGE",
        });
      }
    }
  }
  return {
    actor: {
      ok: true,
      actor: {
        auth_subject: AUTH_ID,
        app_user_id: APP_ID,
        enabled,
        capabilities,
        scopes,
        effective_grants,
      },
    },
  };
}

function sampleEntry(overrides = {}) {
  return {
    entry_id: ENTRY_ID,
    vendor_id: "VND_ALPHA",
    vendor_display_name_snapshot: "Công ty TNHH Alpha",
    vendor_active: true,
    ledger_scope: "PROJECT_ACCOUNTANT",
    project_id: PROJECT_ID,
    project_display_name_snapshot: "Dự án Miền Bắc",
    accountant_ref: ACC_A_ID,
    responsible_accountant_display_name: "Trần Thị Kế Toán A",
    contract_type: "SEASONAL",
    vendor_sequence: 1,
    cursor_sequence: 1,
    document_no: "VFIN-2026-000001",
    document_kind: "DEBT_ADJUSTMENT_VOUCHER",
    document_title_vi: "Phiếu ghi nhận phát sinh tăng công nợ",
    entry_type: "DEBT_RECORDED",
    amount_minor: "15000000",
    balance_before_minor: "0",
    balance_delta_minor: "15000000",
    balance_after_minor: "15000000",
    effective_date: "2026-10-24",
    reason: "Phí cung ứng tuần 3",
    opening_batch_id: null,
    reverses_entry_id: null,
    reverses_document_no: null,
    reversed_by_entry_id: null,
    reversed_by_document_no: null,
    can_reverse: true,
    can_attach_evidence: true,
    evidence: null,
    created_by_display_name: "Trần Thị Kế Toán A",
    created_at: "2026-10-24T02:00:00.000Z",
    internal_disclaimer: VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI,
    ...overrides,
  };
}

function sampleReconciliation(overrides = {}) {
  return {
    reconciliation_id: REC_ID,
    vendor_id: "VND_ALPHA",
    ledger_scope: "PROJECT_ACCOUNTANT",
    project_id: PROJECT_ID,
    project_display_name_snapshot: "Dự án Miền Bắc",
    accountant_ref: ACC_A_ID,
    responsible_accountant_display_name: "Trần Thị Kế Toán A",
    contract_type: "SEASONAL",
    as_of_date: "2026-10-24",
    system_balance_minor: "15000000",
    confirmed_balance_minor: "14500000",
    difference_minor: "-500000",
    ledger_sequence_at_reconciliation: 1,
    reason: "Đối soát biên bản tháng 10",
    can_attach_evidence: true,
    evidence: null,
    created_by_display_name: "Trần Thị Kế Toán A",
    created_at: "2026-10-24T02:05:00.000Z",
    ...overrides,
  };
}

function makeMockRepository({
  actorAccess = {
    authorization_date: "2026-10-24",
    allowed: true,
    can_view: true,
    can_record: true,
    can_reconcile: true,
    can_manage_project_assignments: false,
    visibility_scope: "PROJECT_SCOPED",
    record_scope: "ASSIGNED_PROJECTS",
    reconcile_scope: "ASSIGNED_PROJECTS",
    global_role_code: null,
    active_assigned_project_count: 1,
    authority_source: "accounting_department",
  },
} = {}) {
  const calls = [];
  const sampleAccount = {
    account_ref: ACC_A_ID,
    display_name: "Trần Thị Kế Toán A",
    login_id: "ketoan.a",
    personnel_code: "KT001",
    account_enabled: true,
  };
  return {
    calls,
    repository: {
      async getActorAccess(input) {
        calls.push(["getActorAccess", input]);
        return { ok: true, data: actorAccess };
      },
      async listContextOptions(input) {
        calls.push(["listContextOptions", input]);
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            allowed_actions: {
              visibility_scope: actorAccess.visibility_scope ?? "PROJECT_SCOPED",
              record_scope: actorAccess.record_scope ?? "ASSIGNED_PROJECTS",
              reconcile_scope: actorAccess.reconcile_scope ?? "ASSIGNED_PROJECTS",
              can_view: true,
              can_record: actorAccess.can_record,
              can_reconcile: actorAccess.can_reconcile ?? actorAccess.can_record,
              can_manage_project_assignments: Boolean(actorAccess.can_manage_project_assignments),
            },
            has_legacy_unallocated: false,
            projects: [
              {
                project_id: PROJECT_ID,
                display_name: "Dự án Miền Bắc",
                active: true,
                active_accountant_ref: ACC_A_ID,
                active_accountant_display_name: "Trần Thị Kế Toán A",
                has_active_accountant: true,
                can_record_for_project: actorAccess.can_record,
                can_reconcile_for_project: actorAccess.can_reconcile ?? actorAccess.can_record,
              },
            ],
            vendors: [{ vendor_id: "VND_ALPHA", display_name: "Công ty TNHH Alpha", active: true }],
            accountants: [{ accountant_ref: ACC_A_ID, display_name: "Trần Thị Kế Toán A" }],
          },
        };
      },
      async listVendors(input) {
        calls.push(["listVendors", input]);
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            allowed_actions: {
              visibility_scope: actorAccess.visibility_scope ?? "PROJECT_SCOPED",
              can_view: true,
              can_record: actorAccess.can_record,
              can_reconcile: actorAccess.can_reconcile ?? actorAccess.can_record,
              can_manage_project_assignments: Boolean(actorAccess.can_manage_project_assignments),
              active_assigned_project_count: actorAccess.active_assigned_project_count ?? 1,
            },
            summary: {
              total_payable_minor: "15000000",
              total_advance_minor: "0",
              net_balance_minor: "15000000",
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
            },
            page: 1,
            page_size: 25,
            total: 1,
            has_more: false,
            vendors: [
              {
                vendor_id: "VND_ALPHA",
                display_name: "Công ty TNHH Alpha",
                active: true,
                sub_ledger_count: 1,
                payable_total_minor: "15000000",
                advance_total_minor: "0",
                current_balance_minor: "15000000",
                balance_direction: "PAYABLE",
                entry_count: 1,
                has_opening_entry: false,
                eligible_for_opening: false,
                last_effective_date: "2026-10-24",
                last_entry_at: "2026-10-24T02:00:00.000Z",
                last_reconciled_as_of_date: null,
                sub_ledgers: [
                  {
                    ledger_scope: "PROJECT_ACCOUNTANT",
                    project_id: PROJECT_ID,
                    project_display_name: "Dự án Miền Bắc",
                    accountant_ref: ACC_A_ID,
                    responsible_accountant_display_name: "Trần Thị Kế Toán A",
                    contract_type: "SEASONAL",
                    current_balance_minor: "15000000",
                    balance_direction: "PAYABLE",
                    entry_count: 1,
                    has_opening_entry: false,
                    eligible_for_opening: false,
                    last_reconciled_as_of_date: null,
                  },
                ],
              },
            ],
          },
        };
      },
      async getVendor(input) {
        calls.push(["getVendor", input]);
        const subLedger = {
          ledger_scope: "PROJECT_ACCOUNTANT",
          project_id: PROJECT_ID,
          project_display_name: "Dự án Miền Bắc",
          project_active: true,
          accountant_ref: ACC_A_ID,
          responsible_accountant_display_name: "Trần Thị Kế Toán A",
          contract_type: "SEASONAL",
          is_active_assignment: true,
          current_balance_minor: "15000000",
          balance_direction: "PAYABLE",
          latest_sequence: 1,
          entry_count: 1,
          has_opening_entry: false,
          eligible_for_opening: false,
          can_record_entry: actorAccess.can_record,
          can_reconcile: actorAccess.can_reconcile ?? actorAccess.can_record,
          can_classify_contract_type: false,
          classification: null,
        };
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            allowed_actions: {
              visibility_scope: actorAccess.visibility_scope ?? "PROJECT_SCOPED",
              can_view: true,
              can_record: actorAccess.can_record,
              can_reconcile: actorAccess.can_reconcile ?? actorAccess.can_record,
              can_manage_project_assignments: Boolean(actorAccess.can_manage_project_assignments),
              allowed_entry_types: [
                "DEBT_RECORDED",
                "PAYROLL_RECORDED",
                "PAYMENT_RECORDED",
                "ADVANCE_RECORDED",
                "ADJUSTMENT_INCREASE",
                "ADJUSTMENT_DECREASE",
              ],
            },
            selected_sub_ledger: subLedger,
            sub_ledgers: [subLedger],
            vendor: {
              vendor_id: input.vendor_id,
              display_name: "Công ty TNHH Alpha",
              active: true,
              current_balance_minor: "15000000",
              balance_direction: "PAYABLE",
              latest_sequence: 1,
              entry_count: 1,
              has_opening_entry: false,
              eligible_for_opening: false,
              totals: {
                opening_payable_minor: "0",
                opening_advance_minor: "0",
                debt_recorded_minor: "15000000",
                payroll_recorded_minor: "0",
                payment_recorded_minor: "0",
                advance_recorded_minor: "0",
                adjustment_increase_minor: "0",
                adjustment_decrease_minor: "0",
                reversed_entry_count: 0,
              },
              latest_reconciliation: null,
              recent_reconciliations: [],
            },
          },
        };
      },
      async listVendorEntries(input) {
        calls.push(["listVendorEntries", input]);
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            vendor_id: input.vendor_id,
            page_size: 25,
            has_more: false,
            next_cursor: null,
            entries: [sampleEntry({ vendor_id: input.vendor_id })],
          },
        };
      },
      async getEntry(input) {
        calls.push(["getEntry", input]);
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            allowed_actions: {
              visibility_scope: actorAccess.visibility_scope ?? "PROJECT_SCOPED",
              can_view: true,
              can_record: actorAccess.can_record,
            },
            entry: sampleEntry({ entry_id: input.entry_id }),
          },
        };
      },
      async listVendorReconciliations(input) {
        calls.push(["listVendorReconciliations", input]);
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            vendor_id: input.vendor_id,
            page: 1,
            page_size: 25,
            total: 1,
            has_more: false,
            reconciliations: [sampleReconciliation({ vendor_id: input.vendor_id })],
          },
        };
      },
      async recordEntry(input) {
        calls.push(["recordEntry", input]);
        return {
          ok: true,
          data: { entry: sampleEntry({ project_id: input.project_id }), replayed: false },
        };
      },
      async reverseEntry(input) {
        calls.push(["reverseEntry", input]);
        return {
          ok: true,
          data: {
            reversal_entry: sampleEntry({
              entry_id: REV_ENTRY_ID,
              vendor_sequence: 2,
              cursor_sequence: 2,
              document_no: "VFIN-2026-000002",
              entry_type: "REVERSAL",
              balance_before_minor: "15000000",
              balance_delta_minor: "-15000000",
              balance_after_minor: "0",
              reverses_entry_id: ENTRY_ID,
              reverses_document_no: "VFIN-2026-000001",
              can_reverse: false,
            }),
            reversed_entry: sampleEntry({
              reversed_by_entry_id: REV_ENTRY_ID,
              reversed_by_document_no: "VFIN-2026-000002",
              can_reverse: false,
            }),
            replayed: false,
          },
        };
      },
      async listAccountingPeriods(input) {
        calls.push(["listAccountingPeriods", input]);
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            can_manage_periods: Boolean(actorAccess.can_manage_periods ?? (actorAccess.visibility_scope === "ALL" && actorAccess.record_scope === "ALL")),
            periods: [],
          },
        };
      },
      async createAccountingPeriod(input) {
        calls.push(["createAccountingPeriod", input]);
        return {
          ok: true,
          data: {
            period: {
              period_id: BATCH_ID,
              period_code: input.start_date.slice(0, 7),
              label: input.label,
              start_date: input.start_date,
              end_date: input.end_date,
              status: "OPEN",
              entry_count: 0,
              version: 1,
              closed_at: null,
              closed_by_display_name: null,
              close_reason: null,
              reopened_at: null,
              reopened_by_display_name: null,
              reopen_reason: null,
              last_action_reason: null,
              created_at: "2026-10-01T00:00:00.000Z",
              updated_at: "2026-10-01T00:00:00.000Z",
            },
            replayed: false,
          },
        };
      },
      async updateAccountingPeriod(input) {
        calls.push(["updateAccountingPeriod", input]);
        return {
          ok: true,
          data: {
            period: {
              period_id: input.period_id,
              period_code: input.start_date.slice(0, 7),
              label: input.label,
              start_date: input.start_date,
              end_date: input.end_date,
              status: "OPEN",
              entry_count: 0,
              version: input.expected_version + 1,
              closed_at: null,
              closed_by_display_name: null,
              close_reason: null,
              reopened_at: null,
              reopened_by_display_name: null,
              reopen_reason: null,
              last_action_reason: input.reason,
              created_at: "2026-10-01T00:00:00.000Z",
              updated_at: "2026-10-02T00:00:00.000Z",
            },
            replayed: false,
          },
        };
      },
      async deleteAccountingPeriod(input) {
        calls.push(["deleteAccountingPeriod", input]);
        return {
          ok: true,
          data: {
            deleted_period_id: input.period_id,
            deleted_period_code: "2026-10",
            deleted_label: "Tháng 10/2026",
            replayed: false,
          },
        };
      },
      async closeAccountingPeriod(input) {
        calls.push(["closeAccountingPeriod", input]);
        return {
          ok: true,
          data: {
            period: {
              period_id: input.period_id,
              period_code: "2026-10",
              label: "Tháng 10/2026",
              start_date: "2026-10-01",
              end_date: "2026-10-31",
              status: "CLOSED",
              version: input.expected_version + 1,
              closed_at: "2026-10-31T16:59:59.000Z",
              reopened_at: null,
              last_action_reason: input.reason,
            },
            replayed: false,
          },
        };
      },
      async reopenAccountingPeriod(input) {
        calls.push(["reopenAccountingPeriod", input]);
        return {
          ok: true,
          data: {
            period: {
              period_id: input.period_id,
              period_code: "2026-10",
              label: "Tháng 10/2026",
              start_date: "2026-10-01",
              end_date: "2026-10-31",
              status: "OPEN",
              version: input.expected_version + 1,
              closed_at: "2026-10-31T16:59:59.000Z",
              reopened_at: "2026-11-02T01:00:00.000Z",
              last_action_reason: input.reason,
            },
            replayed: false,
          },
        };
      },
      async previewOpeningBatch(input) {
        calls.push(["previewOpeningBatch", input]);
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            project_id: input.project_id,
            project_display_name: "Dự án Miền Bắc",
            accountant_ref: ACC_A_ID,
            responsible_accountant_display_name: "Trần Thị Kế Toán A",
            contract_type: input.contract_type,
            cutoff_date: input.cutoff_date,
            vendor_count: 1,
            skipped_zero_count: 0,
            total_payable_minor: "15000000",
            total_advance_minor: "0",
            net_balance_minor: "15000000",
            items: [
              {
                vendor_id: "VND_ALPHA",
                display_name: "Công ty TNHH Alpha",
                active: true,
                entry_type: "OPENING_PAYABLE",
                amount_minor: "15000000",
                balance_delta_minor: "15000000",
              },
            ],
          },
        };
      },
      async applyOpeningBatch(input) {
        calls.push(["applyOpeningBatch", input]);
        return {
          ok: true,
          data: {
            batch: {
              batch_id: BATCH_ID,
              ledger_scope: "PROJECT_ACCOUNTANT",
              project_id: input.project_id,
              project_display_name_snapshot: "Dự án Miền Bắc",
              accountant_ref: ACC_A_ID,
              responsible_accountant_display_name: "Trần Thị Kế Toán A",
              contract_type: input.contract_type,
              cutoff_date: input.cutoff_date,
              vendor_count: 1,
              skipped_zero_count: 0,
              total_payable_minor: "15000000",
              total_advance_minor: "0",
              net_balance_minor: "15000000",
              reason: input.reason,
              created_by_display_name: "Trần Thị Kế Toán A",
              created_at: "2026-10-24T02:00:00.000Z",
            },
            entries: [
              sampleEntry({
                contract_type: input.contract_type,
                entry_type: "OPENING_PAYABLE",
                document_kind: "OPENING_BALANCE_VOUCHER",
                opening_batch_id: BATCH_ID,
              }),
            ],
            replayed: false,
          },
        };
      },
      async createReconciliation(input) {
        calls.push(["createReconciliation", input]);
        return {
          ok: true,
          data: {
            reconciliation: sampleReconciliation({
              vendor_id: input.vendor_id,
              project_id: input.project_id,
              contract_type: input.contract_type,
            }),
            replayed: false,
          },
        };
      },
      async classifyUnclassifiedSubLedger(input) {
        calls.push(["classifyUnclassifiedSubLedger", input]);
        return {
          ok: true,
          data: {
            classification: {
              classification_id: BATCH_ID,
              vendor_id: input.vendor_id,
              project_id: input.project_id,
              project_display_name_snapshot: "Dự án Miền Bắc",
              accountant_ref: input.accountant_ref ?? ACC_A_ID,
              responsible_accountant_display_name: "Trần Thị Kế Toán A",
              source_contract_type: "UNCLASSIFIED",
              target_contract_type: input.target_contract_type,
              classified_entry_count: 2,
              classified_reconciliation_count: 1,
              closing_balance_minor: "15000000",
              reason: input.reason,
              classified_by_display_name: "Trần Thị Kế Toán A",
              classified_at: "2026-10-24T02:00:00.000Z",
            },
            replayed: false,
          },
        };
      },
      async updatePartnerTaxType(input) {
        calls.push(["updatePartnerTaxType", input]);
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            partner_kind: input.partner_kind,
            partner_id: input.partner_id,
            vendor_id: input.partner_id,
            display_name: input.partner_kind === "COLLABORATOR" ? "CTV Minh" : "Công ty TNHH Alpha",
            active: true,
            previous_tax_type: null,
            tax_type: input.tax_type,
            previous_default_tax_rate_bps: 0,
            default_tax_rate_bps: input.default_tax_rate_bps ?? 0,
            changed: input.tax_type !== null,
            replayed: false,
          },
        };
      },
      async updateEntryTax(input) {
        calls.push(["updateEntryTax", input]);
        return {
          ok: true,
          data: {
            entry: sampleEntry({
              entry_id: input.entry_id,
              tax_type: "VAT",
              tax_rate_bps: input.tax_rate_bps ?? 800,
              tax_amount_minor: input.tax_amount_minor ?? "1200000",
              tax_signed_delta_minor: input.tax_amount_minor ?? "1200000",
              tax_payee_kind: "PARTNER_VAT",
              tax_settlement_status: input.settle_tax_immediately ? "PAID" : "UNPAID",
              tax_paid_date: input.settle_tax_immediately ? (input.tax_paid_date ?? "2026-10-24") : null,
              can_edit_tax: !input.settle_tax_immediately,
              can_settle_tax: !input.settle_tax_immediately,
            }),
            previous_tax_type: "VAT",
            previous_tax_rate_bps: 0,
            previous_tax_amount_minor: "0",
            changed: true,
            replayed: false,
          },
        };
      },
      async listTaxLedgerItems(input) {
        calls.push(["listTaxLedgerItems", input]);
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            summary: {
              unpaid_vat_minor: "1200000",
              unpaid_tncn_minor: "500000",
              unpaid_total_minor: "1700000",
              paid_total_minor: "0",
              unpaid_count: 2,
              paid_count: 0,
            },
            items: [],
          },
        };
      },
      async settleTaxEntries(input) {
        calls.push(["settleTaxEntries", input]);
        return {
          ok: true,
          data: {
            settlement: {
              settlement_id: BATCH_ID,
              settlement_sequence: 1,
              document_no: "VTAX-2026-000001",
              settlement_kind: "SETTLE",
              tax_type: input.tax_type,
              payee_kind: input.tax_type === "TNCN" ? "STATE_PIT" : "PARTNER_VAT",
              entry_count: input.entry_ids.length,
              total_tax_amount_minor: "1200000",
              paid_date: input.paid_date,
              period_id: input.period_id ?? null,
              period_code: null,
              period_label: null,
              reference_document_no: input.reference_document_no ?? null,
              reason: input.reason,
              reverses_settlement_id: null,
              reverses_document_no: null,
              reversed_by_settlement_id: null,
              reversed_by_document_no: null,
              can_reverse: true,
              created_by_display_name: "Trần Thị Kế Toán A",
              created_at: "2026-10-24T02:00:00.000Z",
            },
            entries: [
              sampleEntry({
                entry_id: input.entry_ids[0],
                tax_type: input.tax_type,
                tax_rate_bps: 800,
                tax_amount_minor: "1200000",
                tax_signed_delta_minor: "1200000",
                tax_payee_kind: input.tax_type === "TNCN" ? "STATE_PIT" : "PARTNER_VAT",
                tax_settlement_status: "PAID",
                tax_paid_date: input.paid_date,
                tax_settlement_id: BATCH_ID,
                tax_settlement_document_no: "VTAX-2026-000001",
                can_settle_tax: false,
                can_reverse_tax_settlement: true,
                can_edit_tax: false,
              }),
            ],
            replayed: false,
          },
        };
      },
      async reverseTaxSettlement(input) {
        calls.push(["reverseTaxSettlement", input]);
        const settledObj = {
          settlement_id: input.settlement_id,
          settlement_sequence: 1,
          document_no: "VTAX-2026-000001",
          settlement_kind: "SETTLE",
          tax_type: "VAT",
          payee_kind: "PARTNER_VAT",
          entry_count: 1,
          total_tax_amount_minor: "1200000",
          paid_date: "2026-10-24",
          period_id: null,
          period_code: null,
          period_label: null,
          reference_document_no: null,
          reason: "Thanh toán VAT",
          reverses_settlement_id: null,
          reverses_document_no: null,
          reversed_by_settlement_id: BATCH_ID,
          reversed_by_document_no: "VTAX-2026-000002",
          can_reverse: false,
          created_by_display_name: "Trần Thị Kế Toán A",
          created_at: "2026-10-24T02:00:00.000Z",
        };
        return {
          ok: true,
          data: {
            reversal_settlement: {
              ...settledObj,
              settlement_id: BATCH_ID,
              settlement_sequence: 2,
              document_no: "VTAX-2026-000002",
              settlement_kind: "REVERSAL",
              paid_date: input.paid_date,
              reason: input.reason,
              reverses_settlement_id: input.settlement_id,
              reverses_document_no: "VTAX-2026-000001",
              reversed_by_settlement_id: null,
              reversed_by_document_no: null,
            },
            reversed_settlement: settledObj,
            entries: [
              sampleEntry({
                tax_type: "VAT",
                tax_rate_bps: 800,
                tax_amount_minor: "1200000",
                tax_signed_delta_minor: "1200000",
                tax_payee_kind: "PARTNER_VAT",
                tax_settlement_status: "UNPAID",
                can_settle_tax: true,
                can_edit_tax: true,
              }),
            ],
            replayed: false,
          },
        };
      },
      async getMonthlyReport(input) {
        calls.push(["getMonthlyReport", input]);
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            allowed_actions: {
              visibility_scope: actorAccess.visibility_scope ?? "ALL",
              can_view: true,
              can_record: actorAccess.can_record,
              can_reconcile: actorAccess.can_reconcile ?? actorAccess.can_record,
              can_manage_project_assignments: Boolean(actorAccess.can_manage_project_assignments),
            },
            filters: {
              month: input.month,
              project_id: input.project_id,
              accountant_ref: input.accountant_ref,
              vendor_id: input.vendor_id,
              contract_type: input.contract_type ?? "all",
            },
            totals: {
              project_revenue_status: "MISSING_CANONICAL_SOURCE",
              project_revenue_minor: null,
              project_accountant_book_count: 1,
              sub_ledger_count: 1,
              obligations_in_month_minor: "15000000",
              paid_in_month_minor: "0",
              advanced_in_month_minor: "0",
              paid_and_advanced_in_month_minor: "0",
              closing_payable_minor: "15000000",
              closing_advance_minor: "0",
            },
            project_accountant_summaries: [],
            rows: [],
            legacy_unallocated_rows: [],
          },
        };
      },
      async listProjectAccountantsAdmin(input) {
        calls.push(["listProjectAccountantsAdmin", input]);
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            eligible_accountants: [sampleAccount],
            page: 1,
            page_size: 25,
            total: 1,
            has_more: false,
            projects: [],
          },
        };
      },
      async assignProjectAccountantAdmin(input) {
        calls.push(["assignProjectAccountantAdmin", input]);
        return {
          ok: true,
          data: {
            assignment_id: ASGN_ID,
            project_id: input.project_id,
            version: 1,
            replayed: false,
          },
        };
      },
      async endProjectAccountantAdmin(input) {
        calls.push(["endProjectAccountantAdmin", input]);
        return {
          ok: true,
          data: {
            assignment_id: input.assignment_id,
            project_id: PROJECT_ID,
            valid_to: input.valid_to ?? "2026-10-24",
            replayed: false,
          },
        };
      },
      async reserveEvidence(input) {
        calls.push(["reserveEvidence", input]);
        return {
          ok: true,
          data: {
            reservation: {
              evidence_id: EV_ID_1,
              target_kind: input.target_kind,
              target_id: input.target_id,
              status: "RESERVED",
              storage_key: `vfin-01/entry/${input.target_id}/${EV_ID_1}`,
              mime_type: input.mime_type,
              size_bytes: input.size_bytes,
              checksum_sha256: input.checksum_sha256,
              reserved_at: "2026-10-24T02:00:00.000Z",
              expires_at: "2026-10-24T02:05:00.000Z",
            },
            superseded_storage_keys: [],
            replayed: false,
          },
        };
      },
      async getEvidenceReservationInfo(input) {
        calls.push(["getEvidenceReservationInfo", input]);
        return {
          ok: true,
          data: {
            evidence_id: input.evidence_id,
            target_kind: "ENTRY",
            target_id: ENTRY_ID,
            status: "RESERVED",
            storage_key: `vfin-01/entry/${ENTRY_ID}/${input.evidence_id}`,
            mime_type: "image/png",
            size_bytes: VALID_PNG.byteLength,
            checksum_sha256: VALID_PNG_SHA,
            expires_at: "2026-10-24T02:05:00.000Z",
            finalized_at: null,
            is_expired: false,
          },
        };
      },
      async finalizeEvidenceReady(input) {
        calls.push(["finalizeEvidenceReady", input]);
        return {
          ok: true,
          data: {
            evidence: {
              evidence_id: input.evidence_id,
              target_kind: "ENTRY",
              target_id: ENTRY_ID,
              status: "READY",
              mime_type: "image/png",
              size_bytes: VALID_PNG.byteLength,
              checksum_sha256: VALID_PNG_SHA,
              finalized_at: "2026-10-24T02:01:00.000Z",
            },
            replayed: false,
          },
        };
      },
      async failEvidenceReservation(input) {
        calls.push(["failEvidenceReservation", input]);
        return {
          ok: true,
          data: { evidence_id: input.evidence_id, status: "FAILED" },
        };
      },
      async expireEvidenceReservation(input) {
        calls.push(["expireEvidenceReservation", input]);
        return {
          ok: true,
          data: { evidence_id: input.evidence_id, status: "EXPIRED" },
        };
      },
      async getEvidenceDownload(input) {
        calls.push(["getEvidenceDownload", input]);
        return {
          ok: true,
          data: {
            evidence_id: input.evidence_id,
            target_kind: "ENTRY",
            target_id: ENTRY_ID,
            storage_key: `vfin-01/entry/${ENTRY_ID}/${input.evidence_id}`,
            mime_type: "image/png",
            size_bytes: VALID_PNG.byteLength,
            checksum_sha256: VALID_PNG_SHA,
            finalized_at: "2026-10-24T02:01:00.000Z",
          },
        };
      },
      async markEvidenceCleaned(input) {
        calls.push(["markEvidenceCleaned", input]);
        return {
          ok: true,
          data: { evidence_id: input.evidence_id, cleaned: true },
        };
      },
      async exportVendors(input) {
        calls.push(["exportVendors", input]);
        if (input.group_by === "project") {
          return {
            ok: true,
            data: {
              authorization_date: "2026-10-24",
              filters: {
                search: input.search ?? null,
                active: input.active ?? "all",
                balance_filter: input.balance_filter ?? "all",
                project_id: input.project_id ?? null,
                accountant_ref: input.accountant_ref ?? null,
                ledger_scope: input.ledger_scope ?? "all",
                contract_type: input.contract_type ?? "all",
                group_by: "project",
              },
              group_by: "project",
              row_cap: 10000,
              total: 1,
              vendors: [],
              projects: [
                {
                  project_id: PROJECT_ID,
                  project_display_name: "Dự án Miền Bắc",
                  project_active: true,
                  partner_count: 2,
                  sub_ledger_count: 2,
                  payable_total_minor: "15000000",
                  advance_total_minor: "0",
                  overdue_payable_minor: "5000000",
                  overdue_entry_count: 1,
                  entry_count: 3,
                  last_effective_date: "2026-10-24",
                },
              ],
            },
          };
        }
        return {
          ok: true,
          data: {
            authorization_date: "2026-10-24",
            filters: {
              search: input.search ?? null,
              active: input.active ?? "all",
              balance_filter: input.balance_filter ?? "all",
              project_id: input.project_id ?? null,
              accountant_ref: input.accountant_ref ?? null,
              ledger_scope: input.ledger_scope ?? "all",
              contract_type: input.contract_type ?? "all",
            },
            row_cap: 10000,
            total: 1,
            vendors: [
              {
                vendor_id: "VND_ALPHA",
                display_name: "Công ty TNHH Alpha",
                active: true,
                sub_ledger_count: 1,
                payable_total_minor: "15000000",
                shared_advance_balance_minor: "100000000",
                last_effective_date: "2026-10-24",
              },
            ],
          },
        };
      },
      async listSharedAdvanceMovements(input) {
        calls.push(["listSharedAdvanceMovements", input]);
        return {
          ok: true,
          data: {
            vendor_id: input.vendor_id,
            vendor_display_name: "Công ty TNHH Alpha",
            vendor_active: true,
            shared_advance_balance_minor: "100000000",
            last_movement_sequence: 1,
            last_effective_date: "2026-10-24",
            last_recorded_at: "2026-10-24T02:00:00.000Z",
            allowed_actions: {
              can_view_shared_advance: actorAccess.can_view_shared_advance ?? true,
              can_fund_vendor_advance: actorAccess.can_fund_vendor_advance ?? false,
              can_record_vendor_refund: actorAccess.can_record_vendor_refund ?? false,
              can_apply_vendor_advance: actorAccess.can_apply_vendor_advance ?? actorAccess.can_record,
            },
            page_size: input.page_size,
            has_more: false,
            next_cursor: null,
            items: [],
            internal_disclaimer: VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI,
          },
        };
      },
      async fundSharedAdvance(input) {
        calls.push(["fundSharedAdvance", input]);
        return {
          ok: true,
          data: {
            movement: {
              movement_id: ENTRY_ID,
              vendor_id: input.vendor_id,
              vendor_display_name_snapshot: "Công ty TNHH Alpha",
              vendor_active: true,
              movement_sequence: 1,
              cursor_sequence: 1,
              document_no: "VFIN-2026-000101",
              document_kind: "SHARED_ADVANCE_VOUCHER",
              document_title_vi: "Phiếu ứng tiền dùng chung cho Vendor",
              movement_type: "ADVANCE_FUNDED",
              amount_minor: input.amount_minor,
              balance_before_minor: "0",
              balance_delta_minor: input.amount_minor,
              balance_after_minor: input.amount_minor,
              effective_date: input.effective_date,
              reason: input.reason,
              project_id: null,
              project_display_name_snapshot: null,
              accountant_ref: null,
              responsible_accountant_display_name: null,
              contract_type: null,
              linked_ledger_entry_id: null,
              linked_ledger_document_no: null,
              reverses_movement_id: null,
              reverses_document_no: null,
              reversed_by_movement_id: null,
              reversed_by_document_no: null,
              can_reverse: true,
              can_attach_evidence: false,
              evidence: null,
              created_by_display_name: "Kế toán cầm tiền",
              created_at: "2026-10-24T02:00:00.000Z",
              internal_disclaimer: VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI,
            },
            shared_advance_balance_minor: input.amount_minor,
            replayed: false,
          },
        };
      },
      async recordVendorRefund(input) {
        calls.push(["recordVendorRefund", input]);
        return {
          ok: true,
          data: {
            movement: {
              movement_id: ENTRY_ID,
              vendor_id: input.vendor_id,
              vendor_display_name_snapshot: "Công ty TNHH Alpha",
              vendor_active: true,
              movement_sequence: 2,
              cursor_sequence: 2,
              document_no: "VFIN-2026-000102",
              document_kind: "VENDOR_REFUND_VOUCHER",
              document_title_vi: "Phiếu thu tiền Vendor hoàn ứng",
              movement_type: "VENDOR_REFUND_RECORDED",
              amount_minor: input.amount_minor,
              balance_before_minor: "100000000",
              balance_delta_minor: `-${input.amount_minor}`,
              balance_after_minor: String(100000000n - BigInt(input.amount_minor)),
              effective_date: input.effective_date,
              reason: input.reason,
              project_id: null,
              project_display_name_snapshot: null,
              accountant_ref: null,
              responsible_accountant_display_name: null,
              contract_type: null,
              linked_ledger_entry_id: null,
              linked_ledger_document_no: null,
              reverses_movement_id: null,
              reverses_document_no: null,
              reversed_by_movement_id: null,
              reversed_by_document_no: null,
              can_reverse: true,
              can_attach_evidence: false,
              evidence: null,
              created_by_display_name: "Kế toán cầm tiền",
              created_at: "2026-10-24T02:00:00.000Z",
              internal_disclaimer: VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI,
            },
            shared_advance_balance_minor: String(100000000n - BigInt(input.amount_minor)),
            replayed: false,
          },
        };
      },
      async applySharedAdvanceOffset(input) {
        calls.push(["applySharedAdvanceOffset", input]);
        return {
          ok: true,
          data: {
            movement: {
              movement_id: REC_ID,
              vendor_id: input.vendor_id,
              vendor_display_name_snapshot: "Công ty TNHH Alpha",
              vendor_active: true,
              movement_sequence: 3,
              cursor_sequence: 3,
              document_no: "VFIN-2026-000103",
              document_kind: "ADVANCE_OFFSET_VOUCHER",
              document_title_vi: "Phiếu khấu trừ số dư ứng dùng chung vào công nợ dự án",
              movement_type: "PROJECT_OFFSET_APPLIED",
              amount_minor: input.amount_minor,
              balance_before_minor: "100000000",
              balance_delta_minor: `-${input.amount_minor}`,
              balance_after_minor: String(100000000n - BigInt(input.amount_minor)),
              effective_date: input.effective_date,
              reason: input.reason,
              project_id: input.project_id,
              project_display_name_snapshot: "Dự án Miền Bắc",
              accountant_ref: ACC_A_ID,
              responsible_accountant_display_name: "Trần Thị Kế Toán A",
              contract_type: input.contract_type,
              linked_ledger_entry_id: ENTRY_ID,
              linked_ledger_document_no: "VFIN-2026-000104",
              reverses_movement_id: null,
              reverses_document_no: null,
              reversed_by_movement_id: null,
              reversed_by_document_no: null,
              can_reverse: true,
              can_attach_evidence: false,
              evidence: null,
              created_by_display_name: "Trần Thị Kế Toán A",
              created_at: "2026-10-24T02:00:00.000Z",
              internal_disclaimer: VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI,
            },
            entry: sampleEntry({
              document_no: "VFIN-2026-000104",
              document_kind: "ADVANCE_OFFSET_VOUCHER",
              document_title_vi: "Phiếu khấu trừ ứng dùng chung vào công nợ dự án",
              entry_type: "ADVANCE_OFFSET_RECORDED",
              contract_type: input.contract_type,
              amount_minor: input.amount_minor,
              balance_before_minor: "15000000",
              balance_delta_minor: `-${input.amount_minor}`,
              balance_after_minor: String(15000000n - BigInt(input.amount_minor)),
              shared_advance_movement_id: REC_ID,
            }),
            shared_advance_balance_minor: String(100000000n - BigInt(input.amount_minor)),
            subledger_balance_minor: String(15000000n - BigInt(input.amount_minor)),
            replayed: false,
          },
        };
      },
      async recordPaymentWithOffset(input) {
        calls.push(["recordPaymentWithOffset", input]);
        const afterPayment = 15000000n - BigInt(input.payment_amount_minor);
        const afterOffset = afterPayment - BigInt(input.offset_amount_minor);
        const sharedAfter = 100000000n - BigInt(input.offset_amount_minor);
        return {
          ok: true,
          data: {
            payment_entry: sampleEntry({
              entry_id: ENTRY_ID,
              document_no: "PT-2026-000201",
              document_kind: "PAYMENT_VOUCHER",
              document_title_vi: "Phiếu thanh toán cho Vendor",
              entry_type: "PAYMENT_RECORDED",
              contract_type: input.contract_type,
              amount_minor: input.payment_amount_minor,
              balance_before_minor: "15000000",
              balance_delta_minor: `-${input.payment_amount_minor}`,
              balance_after_minor: String(afterPayment),
            }),
            offset_entry: sampleEntry({
              entry_id: REV_ENTRY_ID,
              vendor_sequence: 2,
              cursor_sequence: 2,
              document_no: "KT-2026-000202",
              document_kind: "ADVANCE_OFFSET_VOUCHER",
              document_title_vi: "Phiếu khấu trừ ứng Vendor vào công nợ dự án",
              entry_type: "ADVANCE_OFFSET_RECORDED",
              contract_type: input.contract_type,
              amount_minor: input.offset_amount_minor,
              balance_before_minor: String(afterPayment),
              balance_delta_minor: `-${input.offset_amount_minor}`,
              balance_after_minor: String(afterOffset),
            }),
            movement: {
              movement_id: REC_ID,
              vendor_id: input.vendor_id,
              vendor_display_name_snapshot: "Công ty TNHH Alpha",
              vendor_active: true,
              vendor_advance_sequence: 3,
              cursor_sequence: 3,
              document_no: "KT-2026-000203",
              document_kind: "ADVANCE_OFFSET_VOUCHER",
              document_title_vi: "Phiếu khấu trừ số dư ứng dùng chung vào công nợ dự án",
              movement_type: "PROJECT_OFFSET_APPLIED",
              amount_minor: input.offset_amount_minor,
              balance_before_minor: "100000000",
              balance_delta_minor: `-${input.offset_amount_minor}`,
              balance_after_minor: String(sharedAfter),
              effective_date: input.effective_date,
              reason: input.reason,
              project_entry_id: REV_ENTRY_ID,
              project_id: input.project_id,
              project_display_name_snapshot: "Dự án Miền Bắc",
              accountant_ref: ACC_A_ID,
              responsible_accountant_display_name: "Trần Thị Kế Toán A",
              contract_type: input.contract_type,
              reverses_movement_id: null,
              reverses_document_no: null,
              reversed_by_movement_id: null,
              reversed_by_document_no: null,
              can_reverse: true,
              can_attach_evidence: false,
              evidence: null,
              created_by_display_name: "Trần Thị Kế Toán A",
              created_at: "2026-10-24T02:00:00.000Z",
              internal_disclaimer: VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI,
            },
            shared_advance_balance_minor: String(sharedAfter),
            replayed: false,
          },
        };
      },
      async reverseSharedAdvanceMovement(input) {
        calls.push(["reverseSharedAdvanceMovement", input]);
        return {
          ok: true,
          data: {
            reversal_movement: {
              movement_id: REV_ENTRY_ID,
              vendor_id: "VND_ALPHA",
              vendor_display_name_snapshot: "Công ty TNHH Alpha",
              vendor_active: true,
              movement_sequence: 4,
              cursor_sequence: 4,
              document_no: "VFIN-2026-000105",
              document_kind: "SHARED_ADVANCE_REVERSAL_VOUCHER",
              document_title_vi: "Phiếu đảo bút toán số dư ứng dùng chung",
              movement_type: "REVERSAL",
              amount_minor: "10000000",
              balance_before_minor: "90000000",
              balance_delta_minor: "10000000",
              balance_after_minor: "100000000",
              effective_date: input.effective_date ?? "2026-10-24",
              reason: input.reason,
              project_id: null,
              project_display_name_snapshot: null,
              accountant_ref: null,
              responsible_accountant_display_name: null,
              contract_type: null,
              linked_ledger_entry_id: null,
              linked_ledger_document_no: null,
              reverses_movement_id: input.movement_id,
              reverses_document_no: "VFIN-2026-000102",
              reversed_by_movement_id: null,
              reversed_by_document_no: null,
              can_reverse: false,
              can_attach_evidence: false,
              evidence: null,
              created_by_display_name: "Kế toán cầm tiền",
              created_at: "2026-10-24T02:05:00.000Z",
              internal_disclaimer: VENDOR_FINANCE_INTERNAL_DISCLAIMER_VI,
            },
            reversal_entry: null,
            shared_advance_balance_minor: "100000000",
            subledger_balance_minor: null,
            replayed: false,
          },
        };
      },
    },
  };
}

async function discoverRouteFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const results = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await discoverRouteFiles(full)));
    } else if (entry.isFile() && entry.name === "route.ts") {
      results.push(full);
    }
  }
  return results.sort();
}

function extractExportedFunctionBlock(source, verb) {
  const matcher = new RegExp(`export\\s+(?:async\\s+)?function\\s+${verb}\\b`);
  const match = matcher.exec(source);
  if (!match) return null;
  const openParen = source.indexOf("(", match.index);
  let parenDepth = 0;
  let paramsEnd = -1;
  for (let i = openParen; i < source.length; i += 1) {
    if (source[i] === "(") parenDepth += 1;
    else if (source[i] === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        paramsEnd = i;
        break;
      }
    }
  }
  const bodyStart = source.indexOf("{", paramsEnd);
  let braceDepth = 0;
  for (let i = bodyStart; i < source.length; i += 1) {
    if (source[i] === "{") braceDepth += 1;
    else if (source[i] === "}") {
      braceDepth -= 1;
      if (braceDepth === 0) {
        return source.slice(match.index, i + 1);
      }
    }
  }
  return null;
}

test("dynamic route discovery & DIRECT_ENTRY_API_ENABLED hidden 404 gate across all 18 routes (22 handlers) before params, session, repository, storage, or body reads", async () => {
  const rootDir = process.cwd();
  const routeFiles = await discoverRouteFiles(path.join(rootDir, "src/app/api/vendor-finance"));
  const relativeRoutes = routeFiles.map((f) => path.relative(rootDir, f).replaceAll("\\", "/"));

  assert.deepEqual(relativeRoutes.sort(), Object.keys(EXPECTED_ROUTE_METHODS).sort());

  for (const relPath of relativeRoutes) {
    const source = await readFile(path.join(rootDir, relPath), "utf8");
    assert.match(source, /export\s+const\s+dynamic\s*=\s*"force-dynamic"/);

    const expectedMap = EXPECTED_ROUTE_METHODS[relPath];
    for (const verb of ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
      const fnBlock = extractExportedFunctionBlock(source, verb);
      if (!(verb in expectedMap)) {
        assert.equal(fnBlock, null, `${relPath} must not export ${verb}`);
        continue;
      }
      assert.ok(fnBlock, `${relPath} missing exported ${verb}`);
      const gateIdx = fnBlock.indexOf('if (process.env.DIRECT_ENTRY_API_ENABLED !== "true")');
      const handlerIdx = fnBlock.indexOf(expectedMap[verb]);
      assert.ok(gateIdx !== -1, `${relPath} ${verb} must guard DIRECT_ENTRY_API_ENABLED`);
      assert.ok(handlerIdx > gateIdx, `${relPath} ${verb} must guard before calling ${expectedMap[verb]}`);
      if (fnBlock.includes("context.params")) {
        const paramsIdx = fnBlock.indexOf("context.params");
        assert.ok(gateIdx < paramsIdx, `${relPath} ${verb} must guard before awaiting context.params`);
      }
      if (fnBlock.includes("createR2VendorFinanceEvidenceStorage")) {
        const storageIdx = fnBlock.indexOf("createR2VendorFinanceEvidenceStorage");
        assert.ok(gateIdx < storageIdx, `${relPath} ${verb} must guard before creating R2 storage`);
      }
    }
  }

  for (const disabledFlag of [undefined, "", "false", "0", "TRUE", " true "]) {
    let sideEffects = 0;
    const bombDeps = {
      resolveSession: async () => {
        sideEffects += 1;
        throw new Error("resolveSession must not run when gated off");
      },
      repository: new Proxy(
        {},
        {
          get() {
            return async () => {
              sideEffects += 1;
              throw new Error("repository must not run when gated off");
            };
          },
        },
      ),
      storage: {
        available() {
          sideEffects += 1;
          throw new Error("storage must not run when gated off");
        },
      },
    };
    const untouchedBody = () =>
      new ReadableStream(
        {
          pull() {
            sideEffects += 1;
            throw new Error("body must not be read when gated off");
          },
        },
        { highWaterMark: 0 },
      );

    const responses = await Promise.all([
      handleGetVendorFinanceContext(new Request(`${ORIGIN}/api/vendor-finance/context`), disabledFlag, bombDeps),
      handleGetVendorFinanceVendors(new Request(`${ORIGIN}/api/vendor-finance/vendors`), disabledFlag, bombDeps),
      handleGetExportVendorFinanceVendors(new Request(`${ORIGIN}/api/vendor-finance/vendors/export`), disabledFlag, bombDeps),
      handleGetVendorFinanceVendorDetail(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA`), "VND_ALPHA", disabledFlag, bombDeps),
      handleGetVendorFinanceEntries(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/entries`), "VND_ALPHA", disabledFlag, bombDeps),
      handlePostVendorFinanceEntry(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/entries`, { method: "POST", body: untouchedBody(), duplex: "half" }), "VND_ALPHA", disabledFlag, bombDeps),
      handleGetVendorReconciliations(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/reconciliations`), "VND_ALPHA", disabledFlag, bombDeps),
      handlePostVendorReconciliation(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/reconciliations`, { method: "POST", body: untouchedBody(), duplex: "half" }), "VND_ALPHA", disabledFlag, bombDeps),
      handlePostClassifyVendorSubLedger(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/classify-contract-type`, { method: "POST", body: untouchedBody(), duplex: "half" }), "VND_ALPHA", disabledFlag, bombDeps),
      handlePostUpdatePartnerTaxType(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/tax-type`, { method: "POST", body: untouchedBody(), duplex: "half" }), "VND_ALPHA", disabledFlag, bombDeps),
      handleGetVendorSharedAdvanceMovements(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances`), "VND_ALPHA", disabledFlag, bombDeps),
      handlePostFundVendorSharedAdvance(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/fund`, { method: "POST", body: untouchedBody(), duplex: "half" }), "VND_ALPHA", disabledFlag, bombDeps),
      handlePostRecordVendorRefund(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/refund`, { method: "POST", body: untouchedBody(), duplex: "half" }), "VND_ALPHA", disabledFlag, bombDeps),
      handlePostApplyVendorSharedAdvanceOffset(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/apply-offset`, { method: "POST", body: untouchedBody(), duplex: "half" }), "VND_ALPHA", disabledFlag, bombDeps),
      handlePostRecordVendorPaymentWithOffset(new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/settle-with-offset`, { method: "POST", body: untouchedBody(), duplex: "half" }), "VND_ALPHA", disabledFlag, bombDeps),
      handlePostReverseVendorSharedAdvanceMovement(new Request(`${ORIGIN}/api/vendor-finance/shared-advances/${ENTRY_ID}/reverse`, { method: "POST", body: untouchedBody(), duplex: "half" }), ENTRY_ID, disabledFlag, bombDeps),
      handleGetVendorFinanceSingleEntry(new Request(`${ORIGIN}/api/vendor-finance/entries/${ENTRY_ID}`), ENTRY_ID, disabledFlag, bombDeps),
      handlePostReverseVendorFinanceEntry(new Request(`${ORIGIN}/api/vendor-finance/entries/${ENTRY_ID}/reverse`, { method: "POST", body: untouchedBody(), duplex: "half" }), ENTRY_ID, disabledFlag, bombDeps),
      handleGetVendorFinanceAccountingPeriods(new Request(`${ORIGIN}/api/vendor-finance/periods`), disabledFlag, bombDeps),
      handlePostCreateAccountingPeriod(new Request(`${ORIGIN}/api/vendor-finance/periods`, { method: "POST", body: untouchedBody(), duplex: "half" }), disabledFlag, bombDeps),
      handlePostCloseAccountingPeriod(new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/close`, { method: "POST", body: untouchedBody(), duplex: "half" }), BATCH_ID, disabledFlag, bombDeps),
      handlePostReopenAccountingPeriod(new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/reopen`, { method: "POST", body: untouchedBody(), duplex: "half" }), BATCH_ID, disabledFlag, bombDeps),
      handlePostUpdateAccountingPeriod(new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/update`, { method: "POST", body: untouchedBody(), duplex: "half" }), BATCH_ID, disabledFlag, bombDeps),
      handlePostDeleteAccountingPeriod(new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/delete`, { method: "POST", body: untouchedBody(), duplex: "half" }), BATCH_ID, disabledFlag, bombDeps),
      handleGetVendorFinanceMonthlyReport(new Request(`${ORIGIN}/api/vendor-finance/reports/monthly?month=2026-10`), disabledFlag, bombDeps),
      handleGetExportVendorFinanceMonthlyReport(new Request(`${ORIGIN}/api/vendor-finance/reports/monthly/export?month=2026-10`), disabledFlag, bombDeps),
      handleGetProjectAccountantsAdmin(new Request(`${ORIGIN}/api/vendor-finance/admin/project-accountants`), disabledFlag, bombDeps),
      handlePostAssignProjectAccountantAdmin(new Request(`${ORIGIN}/api/vendor-finance/admin/project-accountants`, { method: "POST", body: untouchedBody(), duplex: "half" }), disabledFlag, bombDeps),
      handlePostEndProjectAccountantAdmin(new Request(`${ORIGIN}/api/vendor-finance/admin/project-accountants/${ASGN_ID}/end`, { method: "POST", body: untouchedBody(), duplex: "half" }), ASGN_ID, disabledFlag, bombDeps),
      handlePostReserveVendorFinanceEvidence(new Request(`${ORIGIN}/api/vendor-finance/evidence/reserve`, { method: "POST", body: untouchedBody(), duplex: "half" }), disabledFlag, bombDeps),
      handlePostFinalizeVendorFinanceEvidence(new Request(`${ORIGIN}/api/vendor-finance/evidence/${EV_ID_1}/finalize`, { method: "POST", body: untouchedBody(), duplex: "half" }), EV_ID_1, disabledFlag, bombDeps),
      handleGetDownloadVendorFinanceEvidence(new Request(`${ORIGIN}/api/vendor-finance/evidence/${EV_ID_1}/download`), EV_ID_1, disabledFlag, bombDeps),
      handlePostPreviewVendorFinanceEntriesBatch(new Request(`${ORIGIN}/api/vendor-finance/entries/batch/preview`, { method: "POST", body: untouchedBody(), duplex: "half" }), disabledFlag, bombDeps),
      handlePostRecordVendorFinanceEntriesBatch(new Request(`${ORIGIN}/api/vendor-finance/entries/batch`, { method: "POST", body: untouchedBody(), duplex: "half" }), disabledFlag, bombDeps),
      handleGetVendorFinanceEntriesBatchTemplate(new Request(`${ORIGIN}/api/vendor-finance/entries/batch/template`), disabledFlag, bombDeps),
    ]);

    assert.equal(responses.length, 35);
    for (const res of responses) {
      assert.equal(res.status, 404);
      assert.equal(res.headers.get("cache-control"), "private, no-store");
      assert.deepEqual(await res.json(), { ok: false, code: "NOT_FOUND" });
    }
    assert.equal(sideEffects, 0);
  }
});

test("CSRF, authority headers, invalid JSON, and oversized body (413) are rejected cleanly", async () => {
  const { repository, calls } = makeMockRepository();
  const deps = {
    resolveSession: async () => makeSession(),
    repository,
  };

  // Cross-origin POST -> 403 CSRF_ORIGIN_DENIED
  const csrfRes = await handlePostVendorFinanceEntry(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/entries`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: "https://evil.example",
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
      body: "{}",
    }),
    "VND_ALPHA",
    "true",
    deps,
  );
  assert.equal(csrfRes.status, 403);
  assert.deepEqual(await csrfRes.json(), { ok: false, code: "CSRF_ORIGIN_DENIED" });
  assert.equal(calls.length, 0);

  // Disallowed authority header -> 400 CLIENT_AUTHORITY_FIELD_FORBIDDEN
  const headerRes = await handleGetVendorFinanceVendors(
    new Request(`${ORIGIN}/api/vendor-finance/vendors`, {
      headers: { "x-authority-source": "full_admin" },
    }),
    "true",
    deps,
  );
  assert.equal(headerRes.status, 400);
  assert.deepEqual(await headerRes.json(), { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" });

  // Chunked stream exceeding MAX_VENDOR_FINANCE_MUTATION_JSON_BYTES -> 413 REQUEST_BODY_TOO_LARGE
  const chunk = new TextEncoder().encode("x".repeat(4096));
  let pullCount = 0;
  const oversizedStream = new ReadableStream(
    {
      pull(controller) {
        pullCount += 1;
        controller.enqueue(chunk);
        if (pullCount >= 5) controller.close();
      },
    },
    { highWaterMark: 0 },
  );
  const oversizedRes = await handlePostVendorFinanceEntry(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/entries`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: oversizedStream,
      duplex: "half",
    }),
    "VND_ALPHA",
    "true",
    deps,
  );
  assert.equal(oversizedRes.status, 413);
  assert.deepEqual(await oversizedRes.json(), { ok: false, code: "REQUEST_BODY_TOO_LARGE" });
  assert.ok(pullCount * 4096 > MAX_VENDOR_FINANCE_MUTATION_JSON_BYTES);

  // Declared Content-Length exceeding MAX_VENDOR_FINANCE_MUTATION_JSON_BYTES -> 413
  const oversizedDeclaredRes = await handlePostVendorFinanceEntry(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/entries`, {
      method: "POST",
      headers: {
        ...SAME_ORIGIN_POST_HEADERS,
        "content-length": String(MAX_VENDOR_FINANCE_MUTATION_JSON_BYTES + 1),
      },
      body: "{}",
    }),
    "VND_ALPHA",
    "true",
    deps,
  );
  assert.equal(oversizedDeclaredRes.status, 413);
});

test("HTTP VFIN-02 4-role authorization matrix: Full Admin, Project Accountant, Narrow BoD Reconciler (GLOBAL_RECONCILER), BoD View-Only, and denied personas", async () => {
  // 1. Unauthenticated -> 401
  const unauthRes = await handleGetVendorFinanceVendors(
    new Request(`${ORIGIN}/api/vendor-finance/vendors`),
    "true",
    {
      resolveSession: async () => makeSession({ unauthenticated: true }),
      repository: makeMockRepository().repository,
    },
  );
  assert.equal(unauthRes.status, 401);

  // 2. Active ACCOUNTING department member (Project Accountant: zero direct capabilities!) -> 200 GET, 201 POST entry, 403 on /admin/*
  const acctRepo = makeMockRepository({
    actorAccess: {
      authorization_date: "2026-10-24",
      allowed: true,
      can_view: true,
      can_record: true,
      can_reconcile: true,
      can_manage_project_assignments: false,
      visibility_scope: "PROJECT_SCOPED",
      record_scope: "ASSIGNED_PROJECTS",
      reconcile_scope: "ASSIGNED_PROJECTS",
      global_role_code: null,
      active_assigned_project_count: 1,
      authority_source: "accounting_department",
    },
  });
  const acctDeps = {
    resolveSession: async () => makeSession({ capabilities: [], scopes: [] }),
    repository: acctRepo.repository,
  };
  assert.equal(
    (await handleGetVendorFinanceContext(new Request(`${ORIGIN}/api/vendor-finance/context`), "true", acctDeps)).status,
    200,
  );
  assert.equal(
    (await handleGetVendorFinanceVendors(new Request(`${ORIGIN}/api/vendor-finance/vendors`), "true", acctDeps)).status,
    200,
  );
  const acctPost = await handlePostVendorFinanceEntry(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/entries`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        project_id: PROJECT_ID,
        period_id: PERIOD_ID,
        contract_type: "SEASONAL",
        entry_type: "DEBT_RECORDED",
        amount_minor: "15000000",
        effective_date: "2026-10-24",
        reason: "Phí dịch vụ",
        idempotency_key: IDEM_1,
      }),
    }),
    "VND_ALPHA",
    "true",
    acctDeps,
  );
  assert.equal(acctPost.status, 201);

  const acctClassify = await handlePostClassifyVendorSubLedger(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/classify-contract-type`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        project_id: PROJECT_ID,
        accountant_ref: ACC_A_ID,
        target_contract_type: "OFFICIAL",
        reason: "Phân loại sổ cũ sau khi đối chiếu chứng từ",
        idempotency_key: IDEM_2,
      }),
    }),
    "VND_ALPHA",
    "true",
    acctDeps,
  );
  assert.equal(acctClassify.status, 201);

  const acctAdminDenied = await handleGetProjectAccountantsAdmin(
    new Request(`${ORIGIN}/api/vendor-finance/admin/project-accountants`),
    "true",
    acctDeps,
  );
  assert.equal(acctAdminDenied.status, 403);
  assert.deepEqual(await acctAdminDenied.json(), { ok: false, code: "VENDOR_FINANCE_ADMIN_DENIED" });

  // 3. Narrow BoD Reconciler (`GLOBAL_RECONCILER` / Cash-Holder view+reconcile without `can_record`):
  //    - 200 on GETs (including monthly report returning MISSING_CANONICAL_SOURCE revenue)
  //    - 201 on POST .../reconciliations and POST .../evidence/reserve
  //    - 403 VENDOR_FINANCE_RECORD_DENIED on POST .../entries, reverse, opening-batches
  //    - 403 VENDOR_FINANCE_ADMIN_DENIED on /admin/*
  const narrowReconcilerRepo = makeMockRepository({
    actorAccess: {
      authorization_date: "2026-10-24",
      allowed: true,
      can_view: true,
      can_record: false,
      can_reconcile: true,
      can_manage_project_assignments: false,
      visibility_scope: "ALL",
      record_scope: "NONE",
      reconcile_scope: "ALL",
      global_role_code: "GLOBAL_RECONCILER",
      active_assigned_project_count: 0,
      authority_source: "global_role",
    },
  });
  const narrowReconcilerDeps = {
    resolveSession: async () => makeSession({ capabilities: [], scopes: [] }),
    repository: narrowReconcilerRepo.repository,
    storage: {
      available: () => true,
      async createUploadUrl(input) {
        return {
          url: `https://r2-presign.internal/upload/${encodeURIComponent(input.storage_key)}`,
          expires_at: "2026-10-24T02:05:00.000Z",
          headers: { "Content-Type": input.mime_type },
        };
      },
      async readStagedBounded() {
        return { kind: "missing" };
      },
      async promoteStagedToFinal() {},
      async deleteStaged() {},
      async createDownloadUrl() {
        return { url: "https://r2-presign.internal/dl", expires_at: "2026-10-24T02:05:00.000Z" };
      },
    },
  };

  const reportRes = await handleGetVendorFinanceMonthlyReport(
    new Request(`${ORIGIN}/api/vendor-finance/reports/monthly?month=2026-10`),
    "true",
    narrowReconcilerDeps,
  );
  assert.equal(reportRes.status, 200);
  const reportBody = await reportRes.json();
  assert.equal(reportBody.data.totals.project_revenue_status, "MISSING_CANONICAL_SOURCE");
  assert.equal(reportBody.data.totals.project_revenue_minor, null);

  const narrowRecPost = await handlePostVendorReconciliation(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/reconciliations`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        project_id: PROJECT_ID,
        accountant_ref: ACC_A_ID,
        contract_type: "SEASONAL",
        as_of_date: "2026-10-24",
        confirmed_balance_minor: "14500000",
        reason: "BoD xác nhận đối soát tháng 10",
        idempotency_key: IDEM_1,
      }),
    }),
    "VND_ALPHA",
    "true",
    narrowReconcilerDeps,
  );
  assert.equal(narrowRecPost.status, 201);

  const narrowEvReserve = await handlePostReserveVendorFinanceEvidence(
    new Request(`${ORIGIN}/api/vendor-finance/evidence/reserve`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        target_kind: "RECONCILIATION",
        target_id: REC_ID,
        mime_type: "image/png",
        size_bytes: VALID_PNG.byteLength,
        checksum_sha256: VALID_PNG_SHA,
        idempotency_key: IDEM_2,
      }),
    }),
    "true",
    narrowReconcilerDeps,
  );
  assert.equal(narrowEvReserve.status, 201);

  const narrowEntryDenied = await handlePostVendorFinanceEntry(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/entries`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: "{}",
    }),
    "VND_ALPHA",
    "true",
    narrowReconcilerDeps,
  );
  assert.equal(narrowEntryDenied.status, 403);
  const narrowClassifyDenied = await handlePostClassifyVendorSubLedger(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/classify-contract-type`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: "{}",
    }),
    "VND_ALPHA",
    "true",
    narrowReconcilerDeps,
  );
  assert.equal(narrowClassifyDenied.status, 403);
  assert.deepEqual(await narrowClassifyDenied.json(), { ok: false, code: "VENDOR_FINANCE_RECORD_DENIED" });

  // 4. BoD strictly view-only (`vendor_finance_view @ all` with can_record=false, can_reconcile=false)
  const bodRepo = makeMockRepository({
    actorAccess: {
      authorization_date: "2026-10-24",
      allowed: true,
      can_view: true,
      can_record: false,
      can_reconcile: false,
      can_manage_project_assignments: false,
      visibility_scope: "ALL",
      record_scope: "NONE",
      reconcile_scope: "NONE",
      global_role_code: null,
      active_assigned_project_count: 0,
      authority_source: "direct_grant_view",
    },
  });
  let storageCalledForBod = false;
  const bodDeps = {
    resolveSession: async () =>
      makeSession({
        capabilities: ["vendor_finance_view", "report_analytics_view"],
        scopes: [{ kind: "all" }],
      }),
    repository: bodRepo.repository,
    storage: {
      available() {
        storageCalledForBod = true;
        return true;
      },
    },
  };

  assert.equal(
    (await handleGetVendorFinanceVendorDetail(
      new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA`),
      "VND_ALPHA",
      "true",
      bodDeps,
    )).status,
    200,
  );

  const bodRecDenied = await handlePostVendorReconciliation(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/reconciliations`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: "{}",
    }),
    "VND_ALPHA",
    "true",
    bodDeps,
  );
  assert.equal(bodRecDenied.status, 403);
  assert.deepEqual(await bodRecDenied.json(), { ok: false, code: "VENDOR_FINANCE_RECONCILE_DENIED" });

  for (const postCall of [
    () =>
      handlePostVendorFinanceEntry(
        new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/entries`, {
          method: "POST",
          headers: SAME_ORIGIN_POST_HEADERS,
          body: "{}",
        }),
        "VND_ALPHA",
        "true",
        bodDeps,
      ),
    () =>
      handlePostReverseVendorFinanceEntry(
        new Request(`${ORIGIN}/api/vendor-finance/entries/${ENTRY_ID}/reverse`, {
          method: "POST",
          headers: SAME_ORIGIN_POST_HEADERS,
          body: "{}",
        }),
        ENTRY_ID,
        "true",
        bodDeps,
      ),
    () =>
      handlePostReserveVendorFinanceEvidence(
        new Request(`${ORIGIN}/api/vendor-finance/evidence/reserve`, {
          method: "POST",
          headers: SAME_ORIGIN_POST_HEADERS,
          body: "{}",
        }),
        "true",
        bodDeps,
      ),
    () =>
      handlePostFinalizeVendorFinanceEvidence(
        new Request(`${ORIGIN}/api/vendor-finance/evidence/${EV_ID_1}/finalize`, {
          method: "POST",
          headers: SAME_ORIGIN_POST_HEADERS,
          body: "{}",
        }),
        EV_ID_1,
        "true",
        bodDeps,
      ),
  ]) {
    const res = await postCall();
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { ok: false, code: "VENDOR_FINANCE_RECORD_DENIED" });
  }
  assert.equal(storageCalledForBod, false, "BoD view-only must never touch R2 storage on mutations");

  // 5. Full Admin governance routes succeed (`200`/`201`)
  const adminRepo = makeMockRepository();
  const adminDeps = {
    resolveSession: async () => makeSession(),
    repository: adminRepo.repository,
  };
  assert.equal(
    (await handleGetProjectAccountantsAdmin(
      new Request(`${ORIGIN}/api/vendor-finance/admin/project-accountants`),
      "true",
      adminDeps,
    )).status,
    200,
  );
  const todayVn = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Ho_Chi_Minh",
  }).format(new Date());
  assert.equal(
    (await handlePostAssignProjectAccountantAdmin(
      new Request(`${ORIGIN}/api/vendor-finance/admin/project-accountants`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: JSON.stringify({
          project_id: PROJECT_ID,
          accountant_ref: ACC_A_ID,
          valid_from: todayVn,
          expected_version: 0,
          reason: "Phân công kế toán dự án",
          idempotency_key: IDEM_1,
        }),
      }),
      "true",
      adminDeps,
    )).status,
    201,
  );
  // PR #28 D4 / T0-R2 / UX-03: global-roles admin routes are retired (managed via Permission Groups).

  // 6. Catalog operator, Team Leader, retired `payment_view`/`payment_edit` -> 403 VENDOR_FINANCE_ACCESS_DENIED
  for (const deniedPersona of [
    { capabilities: ["catalog_master_manage"], scopes: [{ kind: "all" }] },
    { capabilities: ["entry_read", "entry_review"], scopes: [{ kind: "team", id: ENTRY_ID }] },
    { capabilities: ["payment_view", "payment_edit"], scopes: [{ kind: "all" }] },
  ]) {
    const deniedRepo = makeMockRepository({
      actorAccess: {
        authorization_date: "2026-10-24",
        allowed: false,
        can_view: false,
        can_record: false,
        can_reconcile: false,
        can_manage_project_assignments: false,
        visibility_scope: "NONE",
        record_scope: "NONE",
        reconcile_scope: "NONE",
        global_role_code: null,
        active_assigned_project_count: 0,
        authority_source: "none",
      },
    });
    const deniedDeps = {
      resolveSession: async () => makeSession(deniedPersona),
      repository: deniedRepo.repository,
    };
    const getRes = await handleGetVendorFinanceVendors(
      new Request(`${ORIGIN}/api/vendor-finance/vendors`),
      "true",
      deniedDeps,
    );
    assert.equal(getRes.status, 403);
    assert.deepEqual(await getRes.json(), { ok: false, code: "VENDOR_FINANCE_ACCESS_DENIED" });
  }
});

test("evidence lifecycle: invalid upload does NOT roll back money entry, cleans staged object, allows clean retry without new money entry, and never leaks storage_key or signed URLs to logs", async () => {
  const stagedObjects = new Map();
  const finalObjects = new Map();
  const deletedStagedKeys = [];
  const reservations = new Map();
  let ledgerEntriesCount = 0;
  let failNextDbFinalize = false;

  const loggedMessages = [];
  const origError = console.error;
  console.error = (...args) => {
    loggedMessages.push(args.map(String).join(" "));
  };

  try {
    const baseMock = makeMockRepository();
    const repository = {
      ...baseMock.repository,
      async recordEntry(input) {
        ledgerEntriesCount += 1;
        return baseMock.repository.recordEntry(input);
      },
      async reserveEvidence(input) {
        const evId = reservations.size === 0 ? EV_ID_1 : EV_ID_2;
        const storageKey = `vfin-01/entry/${input.target_id}/${evId}`;
        const superseded = [];
        for (const prev of reservations.values()) {
          if (prev.status === "RESERVED") {
            prev.status = "EXPIRED";
            superseded.push(prev.storage_key);
          }
        }
        const record = {
          evidence_id: evId,
          target_kind: input.target_kind,
          target_id: input.target_id,
          status: "RESERVED",
          storage_key: storageKey,
          mime_type: input.mime_type,
          size_bytes: input.size_bytes,
          checksum_sha256: input.checksum_sha256,
          reserved_at: "2026-10-24T02:00:00.000Z",
          expires_at: "2026-10-24T02:05:00.000Z",
          finalized_at: null,
          is_expired: false,
          cleaned: false,
        };
        reservations.set(evId, record);
        return {
          ok: true,
          data: {
            reservation: record,
            superseded_storage_keys: superseded,
            replayed: false,
          },
        };
      },
      async getEvidenceReservationInfo(input) {
        const rec = reservations.get(input.evidence_id);
        return { ok: true, data: { ...rec } };
      },
      async failEvidenceReservation(input) {
        const rec = reservations.get(input.evidence_id);
        rec.status = "FAILED";
        return { ok: true, data: { evidence_id: rec.evidence_id, status: "FAILED" } };
      },
      async expireEvidenceReservation(input) {
        const rec = reservations.get(input.evidence_id);
        rec.status = "EXPIRED";
        return { ok: true, data: { evidence_id: rec.evidence_id, status: "EXPIRED" } };
      },
      async markEvidenceCleaned(input) {
        const rec = reservations.get(input.evidence_id);
        rec.cleaned = true;
        return { ok: true, data: { evidence_id: rec.evidence_id, cleaned: true } };
      },
      async finalizeEvidenceReady(input) {
        if (failNextDbFinalize) {
          failNextDbFinalize = false;
          return { ok: false, code: "VENDOR_FINANCE_UNAVAILABLE" };
        }
        const rec = reservations.get(input.evidence_id);
        const replayed = rec.status === "READY";
        rec.status = "READY";
        rec.finalized_at = "2026-10-24T02:02:00.000Z";
        return {
          ok: true,
          data: {
            evidence: {
              evidence_id: rec.evidence_id,
              target_kind: rec.target_kind,
              target_id: rec.target_id,
              status: "READY",
              mime_type: rec.mime_type,
              size_bytes: rec.size_bytes,
              checksum_sha256: rec.checksum_sha256,
              finalized_at: rec.finalized_at,
            },
            replayed,
          },
        };
      },
      async getEvidenceDownload(input) {
        const rec = reservations.get(input.evidence_id);
        return {
          ok: true,
          data: {
            evidence_id: rec.evidence_id,
            target_kind: rec.target_kind,
            target_id: rec.target_id,
            storage_key: rec.storage_key,
            mime_type: rec.mime_type,
            size_bytes: rec.size_bytes,
            checksum_sha256: rec.checksum_sha256,
            finalized_at: rec.finalized_at,
          },
        };
      },
    };

    const storage = {
      available: () => true,
      async createUploadUrl(input) {
        return {
          url: `https://r2-presign.internal/upload/${encodeURIComponent(input.storage_key)}?sig=SECRET_PUT_TOKEN`,
          expires_at: "2026-10-24T02:05:00.000Z",
          headers: { "Content-Type": input.mime_type },
        };
      },
      async readStagedBounded(storageKey) {
        if (!stagedObjects.has(storageKey)) return { kind: "missing" };
        return { kind: "found", bytes: stagedObjects.get(storageKey) };
      },
      async promoteStagedToFinal(input) {
        finalObjects.set(input.storage_key, stagedObjects.get(input.storage_key));
      },
      async deleteStaged(storageKey) {
        stagedObjects.delete(storageKey);
        deletedStagedKeys.push(storageKey);
      },
      async deleteFinal(storageKey) {
        finalObjects.delete(storageKey);
      },
      async createDownloadUrl(input) {
        return {
          url: `https://r2-presign.internal/download/${encodeURIComponent(input.storage_key)}?sig=SECRET_GET_TOKEN`,
          expires_at: "2026-10-24T02:04:00.000Z",
        };
      },
    };

    const deps = {
      resolveSession: async () => makeSession(),
      repository,
      storage,
    };

    // Step 1: Record money entry -> 201
    const entryRes = await handlePostVendorFinanceEntry(
      new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/entries`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: JSON.stringify({
          project_id: PROJECT_ID,
          period_id: PERIOD_ID,
          contract_type: "SEASONAL",
          entry_type: "PAYMENT_RECORDED",
          amount_minor: "5000000",
          effective_date: "2026-10-24",
          reason: "Chi trả đợt 1",
          idempotency_key: IDEM_1,
        }),
      }),
      "VND_ALPHA",
      "true",
      deps,
    );
    assert.equal(entryRes.status, 201);
    assert.equal(ledgerEntriesCount, 1);

    // Step 2: Reserve evidence #1 -> 201, no storage_key leaked
    const res1 = await handlePostReserveVendorFinanceEvidence(
      new Request(`${ORIGIN}/api/vendor-finance/evidence/reserve`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: JSON.stringify({
          target_kind: "ENTRY",
          target_id: ENTRY_ID,
          mime_type: "image/png",
          size_bytes: VALID_PNG.byteLength,
          checksum_sha256: VALID_PNG_SHA,
          idempotency_key: IDEM_2,
        }),
      }),
      "true",
      deps,
    );
    assert.equal(res1.status, 201);
    const res1Body = await res1.json();
    assert.equal("storage_key" in res1Body.data, false);

    // Put corrupted bytes of matching length into staging
    const key1 = reservations.get(EV_ID_1).storage_key;
    stagedObjects.set(key1, new Uint8Array(VALID_PNG.byteLength).fill(0x41));

    // Step 3: Finalize #1 fails with 422, deletes staged object, marks FAILED + cleaned, money entry stays 1!
    const fin1 = await handlePostFinalizeVendorFinanceEvidence(
      new Request(`${ORIGIN}/api/vendor-finance/evidence/${EV_ID_1}/finalize`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: "{}",
      }),
      EV_ID_1,
      "true",
      deps,
    );
    assert.equal(fin1.status, 422);
    assert.deepEqual(await fin1.json(), {
      ok: false,
      code: "VENDOR_FINANCE_EVIDENCE_CONTENT_INVALID",
    });
    assert.equal(stagedObjects.has(key1), false);
    assert.equal(reservations.get(EV_ID_1).status, "FAILED");
    assert.equal(reservations.get(EV_ID_1).cleaned, true);
    assert.equal(ledgerEntriesCount, 1);

    // Step 4: Retry reserve #2 + upload valid PNG + finalize #2 -> 200 READY without creating a 2nd money entry
    const res2 = await handlePostReserveVendorFinanceEvidence(
      new Request(`${ORIGIN}/api/vendor-finance/evidence/reserve`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: JSON.stringify({
          target_kind: "ENTRY",
          target_id: ENTRY_ID,
          mime_type: "image/png",
          size_bytes: VALID_PNG.byteLength,
          checksum_sha256: VALID_PNG_SHA,
          idempotency_key: IDEM_3,
        }),
      }),
      "true",
      deps,
    );
    assert.equal(res2.status, 201);
    const key2 = reservations.get(EV_ID_2).storage_key;
    stagedObjects.set(key2, VALID_PNG);

    failNextDbFinalize = true;
    const fin2TransientErr = await handlePostFinalizeVendorFinanceEvidence(
      new Request(`${ORIGIN}/api/vendor-finance/evidence/${EV_ID_2}/finalize`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: "{}",
      }),
      EV_ID_2,
      "true",
      deps,
    );
    assert.equal(fin2TransientErr.status, 503);
    assert.equal(reservations.get(EV_ID_2).status, "RESERVED");
    assert.equal(stagedObjects.has(key2), true);

    const fin2 = await handlePostFinalizeVendorFinanceEvidence(
      new Request(`${ORIGIN}/api/vendor-finance/evidence/${EV_ID_2}/finalize`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: "{}",
      }),
      EV_ID_2,
      "true",
      deps,
    );
    assert.equal(fin2.status, 200);
    assert.equal(stagedObjects.has(key2), false);
    assert.equal(ledgerEntriesCount, 1);

    const dlRes = await handleGetDownloadVendorFinanceEvidence(
      new Request(`${ORIGIN}/api/vendor-finance/evidence/${EV_ID_2}/download`),
      EV_ID_2,
      "true",
      deps,
    );
    assert.equal(dlRes.status, 200);
    const dlBody = await dlRes.json();
    assert.equal("storage_key" in dlBody.data, false);

    for (const line of loggedMessages) {
      assert.doesNotMatch(line, /SECRET_PUT_TOKEN|SECRET_GET_TOKEN|vfin-01\/entry/);
    }
  } finally {
    console.error = origError;
  }
});

test("evidence expiry lifecycle (Blocker 2 regression): expired reservation transitions to EXPIRED without rollback, cleans staged & final R2 objects, and marks cleaned", async () => {
  const stagedObjects = new Map();
  const finalObjects = new Map();
  const EV_EXP_1 = "60000000-0000-4000-8000-000000000011";
  const EV_EXP_2 = "60000000-0000-4000-8000-000000000012";
  const keyExp1 = `vfin-01/entry/${ENTRY_ID}/${EV_EXP_1}`;
  const keyExp2 = `vfin-01/entry/${ENTRY_ID}/${EV_EXP_2}`;

  const state = new Map([
    [
      EV_EXP_1,
      {
        evidence_id: EV_EXP_1,
        target_kind: "ENTRY",
        target_id: ENTRY_ID,
        status: "RESERVED",
        storage_key: keyExp1,
        mime_type: "image/png",
        size_bytes: VALID_PNG.byteLength,
        checksum_sha256: VALID_PNG_SHA,
        expires_at: "2026-10-24T01:59:00.000Z",
        finalized_at: null,
        is_expired: true,
        cleaned: false,
      },
    ],
    [
      EV_EXP_2,
      {
        evidence_id: EV_EXP_2,
        target_kind: "ENTRY",
        target_id: ENTRY_ID,
        status: "RESERVED",
        storage_key: keyExp2,
        mime_type: "image/png",
        size_bytes: VALID_PNG.byteLength,
        checksum_sha256: VALID_PNG_SHA,
        expires_at: "2026-10-24T02:05:00.000Z",
        finalized_at: null,
        is_expired: false,
        cleaned: false,
      },
    ],
  ]);

  stagedObjects.set(keyExp1, VALID_PNG);
  finalObjects.set(keyExp1, VALID_PNG);
  stagedObjects.set(keyExp2, VALID_PNG);

  const rpcRepo = createVendorFinanceRepository(async (fnName, params) => {
    if (fnName === "vendor_finance_get_actor_access") {
      return {
        data: {
          authorization_date: "2026-10-24",
          allowed: true,
          can_view: true,
          can_record: true,
          can_reconcile: true,
          can_manage_project_assignments: false,
          visibility_scope: "PROJECT_SCOPED",
          record_scope: "ASSIGNED_PROJECTS",
          reconcile_scope: "ASSIGNED_PROJECTS",
          global_role_code: null,
          active_assigned_project_count: 1,
          authority_source: "accounting_department",
        },
        error: null,
      };
    }
    const rec = state.get(params.p_evidence_id);
    if (fnName === "vendor_finance_complete_evidence") {
      if (params.p_outcome === "INFO") {
        if (rec.is_expired && rec.status === "RESERVED") {
          rec.status = "EXPIRED";
        }
        return {
          data: {
            evidence_id: rec.evidence_id,
            target_kind: rec.target_kind,
            target_id: rec.target_id,
            status: rec.status,
            storage_key: rec.storage_key,
            mime_type: rec.mime_type,
            size_bytes: rec.size_bytes,
            checksum_sha256: rec.checksum_sha256,
            expires_at: rec.expires_at,
            finalized_at: rec.finalized_at,
            is_expired: rec.status === "EXPIRED",
          },
          error: null,
        };
      }
      if (params.p_outcome === "READY") {
        rec.status = "EXPIRED";
        return {
          data: {
            expired: true,
            evidence_id: rec.evidence_id,
            status: "EXPIRED",
            failure_code: "RESERVATION_TTL_EXPIRED",
          },
          error: null,
        };
      }
      if (params.p_outcome === "EXPIRED") {
        rec.status = "EXPIRED";
        return {
          data: {
            evidence_id: rec.evidence_id,
            status: "EXPIRED",
            failure_code: params.p_failure_code ?? "RESERVATION_TTL_EXPIRED",
          },
          error: null,
        };
      }
    }
    if (fnName === "vendor_finance_mark_evidence_cleaned") {
      assert.equal(rec.status, "EXPIRED");
      rec.cleaned = true;
      return {
        data: { evidence_id: rec.evidence_id, cleaned: true },
        error: null,
      };
    }
    throw new Error(`Unexpected RPC: ${fnName}`);
  });

  const storage = {
    available: () => true,
    async createUploadUrl() {
      throw new Error("unexpected");
    },
    async readStagedBounded(storageKey) {
      if (!stagedObjects.has(storageKey)) return { kind: "missing" };
      return { kind: "found", bytes: stagedObjects.get(storageKey) };
    },
    async promoteStagedToFinal(input) {
      finalObjects.set(input.storage_key, stagedObjects.get(input.storage_key));
    },
    async deleteStaged(storageKey) {
      stagedObjects.delete(storageKey);
    },
    async deleteFinal(storageKey) {
      finalObjects.delete(storageKey);
    },
    async createDownloadUrl() {
      throw new Error("unexpected");
    },
  };

  const deps = {
    resolveSession: async () => makeSession(),
    repository: rpcRepo,
    storage,
  };

  const resExp1 = await handlePostFinalizeVendorFinanceEvidence(
    new Request(`${ORIGIN}/api/vendor-finance/evidence/${EV_EXP_1}/finalize`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: "{}",
    }),
    EV_EXP_1,
    "true",
    deps,
  );
  assert.equal(resExp1.status, 409);
  assert.equal(state.get(EV_EXP_1).status, "EXPIRED");
  assert.equal(state.get(EV_EXP_1).cleaned, true);
  assert.equal(stagedObjects.has(keyExp1), false);
  assert.equal(finalObjects.has(keyExp1), false);

  const resExp2 = await handlePostFinalizeVendorFinanceEvidence(
    new Request(`${ORIGIN}/api/vendor-finance/evidence/${EV_EXP_2}/finalize`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: "{}",
    }),
    EV_EXP_2,
    "true",
    deps,
  );
  assert.equal(resExp2.status, 409);
  assert.equal(state.get(EV_EXP_2).status, "EXPIRED");
  assert.equal(state.get(EV_EXP_2).cleaned, true);
  assert.equal(stagedObjects.has(keyExp2), false);
  assert.equal(finalObjects.has(keyExp2), false);
});

test("createVendorFinanceRepository maps known VFIN-01 & VFIN-02 SQL tokens & fails closed on non-canonical RPC projections", async () => {
  const repoConflict = createVendorFinanceRepository(async () => ({
    data: null,
    error: { code: "23514", message: "VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN" },
  }));
  const conflictRes = await repoConflict.recordEntry({
    auth_subject: AUTH_ID,
    app_user_id: APP_ID,
    project_id: PROJECT_ID,
    period_id: PERIOD_ID,
    contract_type: "SEASONAL",
    vendor_id: "VND_INACTIVE",
    entry_type: "DEBT_RECORDED",
    amount_minor: "1000",
    effective_date: "2026-10-24",
    reason: "Test",
    idempotency_key: IDEM_1,
    request_fingerprint: "a".repeat(64),
  });
  assert.deepEqual(conflictRes, {
    ok: false,
    code: "VENDOR_FINANCE_VENDOR_INACTIVE_ENTRY_FORBIDDEN",
  });

  const origError = console.error;
  console.error = () => {};
  try {
    const repoMalformed = createVendorFinanceRepository(async () => ({
      data: {
        authorization_date: "2026-10-24",
        allowed: true,
        can_view: true,
        can_record: true,
        can_reconcile: true,
        can_manage_project_assignments: true,
        visibility_scope: "ALL",
        record_scope: "ALL",
        reconcile_scope: "ALL",
        global_role_code: null,
        active_assigned_project_count: 0,
        authority_source: "full_admin",
        leaked_app_user_id: APP_ID,
      },
      error: null,
    }));
    const malformedRes = await repoMalformed.getActorAccess({
      auth_subject: AUTH_ID,
      app_user_id: APP_ID,
    });
    assert.deepEqual(malformedRes, {
      ok: false,
      code: "VENDOR_FINANCE_UNAVAILABLE",
    });
  } finally {
    console.error = origError;
  }
});

test("VFIN-04 HTTP authority & shared advance / export routes: CASH_HOLDER vs Project Accountant vs Export Row Cap", async () => {
  // 1. CASH_HOLDER (can_record=false, can_fund_vendor_advance=true, can_record_vendor_refund=true, can_apply_vendor_advance=false)
  const cashHolderRepo = makeMockRepository({
    actorAccess: {
      authorization_date: "2026-10-24",
      allowed: true,
      can_view: true,
      can_record: false,
      can_reconcile: true,
      can_manage_project_assignments: false,
      can_view_shared_advance: true,
      can_fund_vendor_advance: true,
      can_record_vendor_refund: true,
      can_apply_vendor_advance: false,
      visibility_scope: "ALL",
      record_scope: "NONE",
      reconcile_scope: "ALL",
      global_role_code: "CASH_HOLDER",
      active_assigned_project_count: 0,
      authority_source: "global_role",
    },
  });
  const cashHolderDeps = {
    resolveSession: async () => makeSession({ capabilities: [], scopes: [] }),
    repository: cashHolderRepo.repository,
  };

  // CASH_HOLDER can fund shared advance
  const fundRes = await handlePostFundVendorSharedAdvance(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/fund`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        amount_minor: "100000000",
        effective_date: "2026-10-24",
        reason: "Ứng tiền dùng chung cho Vendor Alpha",
        idempotency_key: IDEM_1,
      }),
    }),
    "VND_ALPHA",
    "true",
    cashHolderDeps,
  );
  assert.equal(fundRes.status, 201);
  const fundJson = await fundRes.json();
  assert.equal(fundJson.data.shared_advance_balance_minor, "100000000");

  // Sending project_id to fund or refund is rejected with 400 CLIENT_AUTHORITY_FIELD_FORBIDDEN
  const fundWithProjectRes = await handlePostFundVendorSharedAdvance(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/fund`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        project_id: PROJECT_ID,
        amount_minor: "100000000",
        effective_date: "2026-10-24",
        reason: "Ứng tiền kèm project_id",
        idempotency_key: IDEM_1,
      }),
    }),
    "VND_ALPHA",
    "true",
    cashHolderDeps,
  );
  assert.equal(fundWithProjectRes.status, 400);
  assert.deepEqual(await fundWithProjectRes.json(), {
    ok: false,
    code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  });

  // CASH_HOLDER can record vendor refund
  const refundRes = await handlePostRecordVendorRefund(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/refund`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        amount_minor: "10000000",
        effective_date: "2026-10-24",
        reason: "Vendor hoàn ứng tiền mặt",
        idempotency_key: IDEM_2,
      }),
    }),
    "VND_ALPHA",
    "true",
    cashHolderDeps,
  );
  assert.equal(refundRes.status, 201);

  // CASH_HOLDER can reverse shared advance movement
  const revSharedRes = await handlePostReverseVendorSharedAdvanceMovement(
    new Request(`${ORIGIN}/api/vendor-finance/shared-advances/${ENTRY_ID}/reverse`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        effective_date: "2026-10-24",
        reason: "Đảo bút toán hoàn ứng",
        idempotency_key: IDEM_3,
      }),
    }),
    ENTRY_ID,
    "true",
    cashHolderDeps,
  );
  assert.equal(revSharedRes.status, 201);

  // CASH_HOLDER is denied on apply-offset and project sub-ledger entry
  const cashApplyDenied = await handlePostApplyVendorSharedAdvanceOffset(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/apply-offset`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: "{}",
    }),
    "VND_ALPHA",
    "true",
    cashHolderDeps,
  );
  assert.equal(cashApplyDenied.status, 403);
  assert.deepEqual(await cashApplyDenied.json(), {
    ok: false,
    code: "VENDOR_FINANCE_RECORD_DENIED",
  });

  // 2. Project Accountant (can_record=true, can_fund_vendor_advance=false, can_record_vendor_refund=false, can_apply_vendor_advance=true)
  const acctRepo = makeMockRepository({
    actorAccess: {
      authorization_date: "2026-10-24",
      allowed: true,
      can_view: true,
      can_record: true,
      can_reconcile: true,
      can_manage_project_assignments: false,
      can_view_shared_advance: true,
      can_fund_vendor_advance: false,
      can_record_vendor_refund: false,
      can_apply_vendor_advance: true,
      visibility_scope: "PROJECT_SCOPED",
      record_scope: "ASSIGNED_PROJECTS",
      reconcile_scope: "ASSIGNED_PROJECTS",
      global_role_code: null,
      active_assigned_project_count: 1,
      authority_source: "accounting_department",
    },
  });
  const acctDeps = {
    resolveSession: async () => makeSession({ capabilities: [], scopes: [] }),
    repository: acctRepo.repository,
  };

  // Project Accountant is denied on fund and refund
  for (const deniedCall of [
    () =>
      handlePostFundVendorSharedAdvance(
        new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/fund`, {
          method: "POST",
          headers: SAME_ORIGIN_POST_HEADERS,
          body: "{}",
        }),
        "VND_ALPHA",
        "true",
        acctDeps,
      ),
    () =>
      handlePostRecordVendorRefund(
        new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/refund`, {
          method: "POST",
          headers: SAME_ORIGIN_POST_HEADERS,
          body: "{}",
        }),
        "VND_ALPHA",
        "true",
        acctDeps,
      ),
  ]) {
    const res = await deniedCall();
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { ok: false, code: "VENDOR_FINANCE_RECORD_DENIED" });
  }

  // Project Accountant can view shared advances, apply offset, and export vendors (GET & POST)
  const listMovRes = await handleGetVendorSharedAdvanceMovements(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances`),
    "VND_ALPHA",
    "true",
    acctDeps,
  );
  assert.equal(listMovRes.status, 200);

  const applyOffsetRes = await handlePostApplyVendorSharedAdvanceOffset(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/apply-offset`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        project_id: PROJECT_ID,
        contract_type: "SEASONAL",
        amount_minor: "15000000",
        effective_date: "2026-10-24",
        reason: "Khấu trừ ứng vào công nợ thời vụ dự án Miền Bắc",
        idempotency_key: IDEM_1,
      }),
    }),
    "VND_ALPHA",
    "true",
    acctDeps,
  );
  assert.equal(applyOffsetRes.status, 201);
  const applyOffsetJson = await applyOffsetRes.json();
  assert.equal(applyOffsetJson.data.entry.entry_type, "ADVANCE_OFFSET_RECORDED");
  assert.equal(applyOffsetJson.data.shared_advance_balance_minor, "85000000");
  assert.equal(applyOffsetJson.data.subledger_balance_minor, "0");

  const getExportRes = await handleGetExportVendorFinanceVendors(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/export?project_id=${PROJECT_ID}&contract_type=SEASONAL`),
    "true",
    acctDeps,
  );
  assert.equal(getExportRes.status, 200);
  assert.equal(
    getExportRes.headers.get("content-type"),
    VENDOR_FINANCE_EXPORT_XLSX_CONTENT_TYPE,
  );
  assert.match(
    getExportRes.headers.get("content-disposition") ?? "",
    /attachment;\s*filename="danh-sach-vendor-cong-no-2026-10-24\.xlsx"/,
  );
  assert.equal(getExportRes.headers.get("cache-control"), "private, no-store");
  assert.equal(getExportRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(getExportRes.headers.get("referrer-policy"), "no-referrer");
  const exportBytes = new Uint8Array(await getExportRes.arrayBuffer());
  assert.equal(exportBytes[0], 0x50);
  assert.equal(exportBytes[1], 0x4b);
  assert.equal(exportBytes[2], 0x03);
  assert.equal(exportBytes[3], 0x04);

  // 3. Export row cap exceeded returns 422 VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED
  const capExceededDeps = {
    resolveSession: async () => makeSession({ capabilities: [], scopes: [] }),
    repository: {
      ...acctRepo.repository,
      async exportVendors() {
        return { ok: false, code: "VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED" };
      },
    },
  };
  const capExceededRes = await handleGetExportVendorFinanceVendors(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/export`),
    "true",
    capExceededDeps,
  );
  assert.equal(capExceededRes.status, 422);
  assert.deepEqual(await capExceededRes.json(), {
    ok: false,
    code: "VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED",
  });
});

test("VFIN-04 XLSX export builder & route: 8 canonical columns, exact BigInt text strings, formula neutralization, empty list, and sanitized 503 on builder failure", async () => {
  const sampleData = {
    authorization_date: "2026-10-24",
    allowed_actions: {
      can_view: true,
      can_record: true,
      can_reconcile: true,
      can_manage_project_assignments: false,
      can_view_shared_advance: true,
      can_fund_vendor_advance: false,
      can_record_vendor_refund: false,
      can_apply_vendor_advance: true,
      visibility_scope: "ALL",
    },
    filters: {
      search: "",
      active: "all",
      balance_filter: "all",
      project_id: null,
      accountant_ref: null,
      ledger_scope: "ALL",
      contract_type: "all",
    },
    summary: {
      total_payable_minor: "9007199254740993",
      total_advance_minor: "0",
      total_shared_advance_minor: "123456789012345678",
      net_balance_minor: "9007199254740993",
      vendors_with_balance_count: 1,
    },
    total: 4,
    vendors: [
      {
        vendor_id: "=VND_FORMULA",
        display_name: "+Công ty TNHH Tiếng Việt Đặc Biệt",
        active: true,
        payable_total_minor: "9007199254740993",
        current_balance_minor: "9007199254740993",
        balance_direction: "PAYABLE",
        shared_advance_balance_minor: "123456789012345678",
        entry_count: 3,
        has_opening_entry: true,
        last_effective_date: "2026-10-24",
        sub_ledger_count: 2,
        sub_ledgers: [],
        latest_reconciliation: null,
      },
      {
        vendor_id: "-VND_MINUS",
        display_name: "@Vendor Inactive",
        active: false,
        payable_total_minor: "0",
        current_balance_minor: "0",
        balance_direction: "BALANCED",
        shared_advance_balance_minor: "0",
        entry_count: 0,
        has_opening_entry: false,
        last_effective_date: null,
        sub_ledger_count: 0,
        sub_ledgers: [],
        latest_reconciliation: null,
      },
      {
        vendor_id: "\t=VND_TAB_FORMULA",
        display_name: "  +Leading Whitespace Formula",
        active: true,
        payable_total_minor: "500000",
        current_balance_minor: "500000",
        balance_direction: "PAYABLE",
        shared_advance_balance_minor: "250000",
        entry_count: 1,
        has_opening_entry: true,
        last_effective_date: "2026-10-20",
        sub_ledger_count: 1,
        sub_ledgers: [],
        latest_reconciliation: null,
      },
    ],
  };

  const bytes = await buildVendorFinanceExportXlsx(sampleData.vendors);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(bytes));
  const sheet = workbook.getWorksheet(VENDOR_FINANCE_EXPORT_WORKSHEET_NAME);
  assert.ok(sheet);

  const headerValues = VENDOR_FINANCE_EXPORT_COLUMNS.map((_, idx) =>
    String(sheet.getRow(1).getCell(idx + 1).value ?? ""),
  );
  assert.deepEqual(headerValues, [
    "STT",
    "Loại đối tác",
    "Mã đối tác",
    "Tên đối tác",
    "Loại thuế",
    "Trạng thái",
    "Số sổ dự án",
    "Số dư đầu kỳ (VND)",
    "Nợ trong kỳ (VND)",
    "Đã thanh toán (VND)",
    "Công nợ phải trả (VND)",
    "Đang dư ứng theo sổ (VND)",
    "Số dư ứng dùng chung (VND)",
    "Cảnh báo quá hạn",
    "Nợ quá hạn (VND)",
    "Số khoản quá hạn",
    "Ngày thực hiện giao dịch gần nhất",
    "Thuế phát sinh kỳ (VND)",
    "Tổng chi phí kỳ (Có thuế) (VND)",
    "VAT chưa trả ĐT (VND)",
    "TNCN chưa nộp NN (VND)",
    "Tổng phải trả + Thuế tồn (VND)",
  ]);

  // Row 2: Formula neutralized & BigInt preserved as exact string without precision loss
  const row2 = sheet.getRow(2);
  assert.equal(row2.getCell(1).value, "1");
  assert.equal(row2.getCell(2).value, "Vendor");
  assert.equal(row2.getCell(3).value, "'=VND_FORMULA");
  assert.equal(row2.getCell(4).value, "'+Công ty TNHH Tiếng Việt Đặc Biệt");
  assert.equal(row2.getCell(5).value, "Chưa phân loại");
  assert.equal(row2.getCell(6).value, "Đang hoạt động");
  assert.equal(row2.getCell(7).value, "2");
  assert.equal(row2.getCell(8).value, "0");
  assert.equal(row2.getCell(9).value, "0");
  assert.equal(row2.getCell(10).value, "0");
  assert.equal(row2.getCell(11).value, "9007199254740993");
  assert.equal(row2.getCell(12).value, "0");
  assert.equal(row2.getCell(13).value, "123456789012345678");
  assert.equal(row2.getCell(14).value, "Không quá hạn");
  assert.equal(row2.getCell(15).value, "0");
  assert.equal(row2.getCell(16).value, "0");
  assert.equal(row2.getCell(17).value, "2026-10-24");

  // Row 3: Zero amounts and inactive vendor
  const row3 = sheet.getRow(3);
  assert.equal(row3.getCell(3).value, "'-VND_MINUS");
  assert.equal(row3.getCell(4).value, "'@Vendor Inactive");
  assert.equal(row3.getCell(6).value, "Ngừng hoạt động");
  assert.equal(row3.getCell(11).value, "0");
  assert.equal(row3.getCell(13).value, "0");
  assert.equal(row3.getCell(17).value, "");

  // Row 4: Leading whitespace + formula trigger neutralized
  const row4 = sheet.getRow(4);
  assert.equal(row4.getCell(3).value, "'\t=VND_TAB_FORMULA");
  assert.equal(row4.getCell(4).value, "'  +Leading Whitespace Formula");

  // Empty vendor list produces valid 1-row (header-only) workbook
  const emptyBytes = await buildVendorFinanceExportXlsx([]);
  const emptyWb = new ExcelJS.Workbook();
  await emptyWb.xlsx.load(Buffer.from(emptyBytes));
  const emptySheet = emptyWb.getWorksheet(VENDOR_FINANCE_EXPORT_WORKSHEET_NAME);
  assert.equal(emptySheet.rowCount, 1);

  // Builder exception returns 503 VENDOR_FINANCE_UNAVAILABLE and never logs vendor names/amounts
  const loggedErrors = [];
  const origConsoleError = console.error;
  console.error = (...args) => {
    loggedErrors.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  };
  try {
    const baseMock = makeMockRepository();
    const failBuilderRes = await handleGetExportVendorFinanceVendors(
      new Request(`${ORIGIN}/api/vendor-finance/vendors/export`),
      "true",
      {
        resolveSession: async () => makeSession(),
        repository: baseMock.repository,
        buildExportXlsx: async () => {
          throw new Error("Sensitive failure for Vendor Alpha 9007199254740993");
        },
      },
    );
    assert.equal(failBuilderRes.status, 503);
    assert.deepEqual(await failBuilderRes.json(), {
      ok: false,
      code: "VENDOR_FINANCE_UNAVAILABLE",
    });
    assert.equal(loggedErrors.some((line) => line.includes("Vendor Alpha") || line.includes("9007199254740993")), false);
  } finally {
    console.error = origConsoleError;
  }
});

test("VFIN-05 handlePostRecordVendorPaymentWithOffset: atomic combined payment + advance offset (201, 200 replay, 400 validation, 422 insufficient balance)", async () => {
  const { repository, calls } = makeMockRepository();
  const deps = {
    resolveSession: async () => makeSession(),
    repository,
  };

  const validBody = {
    project_id: PROJECT_ID,
    period_id: PERIOD_ID,
    contract_type: "SEASONAL",
    payment_amount_minor: "6000000",
    offset_amount_minor: "4000000",
    effective_date: "2026-10-25",
    reason: "Thanh toán 6tr TM/CK + khấu trừ ứng 4tr COASIA",
    idempotency_key: IDEM_1,
  };

  const createdRes = await handlePostRecordVendorPaymentWithOffset(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/settle-with-offset`, {
      method: "POST",
      headers: {
        ...SAME_ORIGIN_POST_HEADERS,
        "Idempotency-Key": IDEM_1,
      },
      body: JSON.stringify(validBody),
    }),
    "VND_ALPHA",
    "true",
    deps,
  );
  assert.equal(createdRes.status, 201);
  const createdJson = await createdRes.json();
  assert.equal(createdJson.ok, true);
  assert.equal(createdJson.data.payment_entry.entry_type, "PAYMENT_RECORDED");
  assert.equal(createdJson.data.payment_entry.amount_minor, "6000000");
  assert.equal(createdJson.data.offset_entry.entry_type, "ADVANCE_OFFSET_RECORDED");
  assert.equal(createdJson.data.offset_entry.amount_minor, "4000000");
  assert.equal(createdJson.data.movement.movement_type, "PROJECT_OFFSET_APPLIED");
  assert.equal(createdJson.data.replayed, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "recordPaymentWithOffset");

  // Invalid zero payment_amount_minor -> 422 VENDOR_FINANCE_AMOUNT_INVALID
  const badAmountRes = await handlePostRecordVendorPaymentWithOffset(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/shared-advances/settle-with-offset`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({ ...validBody, payment_amount_minor: "0" }),
    }),
    "VND_ALPHA",
    "true",
    deps,
  );
  assert.equal(badAmountRes.status, 422);
  assert.deepEqual(await badAmountRes.json(), {
    ok: false,
    code: "VENDOR_FINANCE_AMOUNT_INVALID",
  });
});

test("Monthly report XLSX builder: 2 worksheets, 18/26 columns, zero revenue column, signed VND numbers, formula neutralization, and empty fallback", async () => {
  assert.equal(VENDOR_FINANCE_MONTHLY_SUMMARY_SHEET_NAME.length <= 31, true);
  assert.equal(VENDOR_FINANCE_MONTHLY_PROJECT_SUMMARY_SHEET_NAME.length <= 31, true);
  assert.equal(VENDOR_FINANCE_MONTHLY_PARTNER_SUMMARY_SHEET_NAME.length <= 31, true);
  assert.equal(VENDOR_FINANCE_MONTHLY_DETAIL_SHEET_NAME.length <= 31, true);
  assert.equal(VENDOR_FINANCE_MONTHLY_NON_PROJECT_SHEET_NAME.length <= 31, true);
  assert.equal(VENDOR_FINANCE_MONTHLY_SUMMARY_EXPORT_COLUMNS.length, 23);
  assert.equal(VENDOR_FINANCE_MONTHLY_DETAIL_EXPORT_COLUMNS.length, 31);
  assert.equal(vendorFinanceMonthlyReportExportFilename("2026-11"), "bao-cao-cong-no-vendor-2026-11.xlsx");
  assert.match(
    vendorFinanceMonthlyReportExportFilename("../bad"),
    /^bao-cao-cong-no-vendor-[0-9]{4}-[0-9]{2}\.xlsx$/,
  );

  const sampleReport = {
    authorization_date: "2026-11-26",
    allowed_actions: {
      visibility_scope: "ALL",
      can_view: true,
      can_record: true,
      can_reconcile: true,
      can_manage_project_assignments: false,
      can_view_shared_advance: true,
      can_fund_vendor_advance: false,
      can_record_vendor_refund: false,
      can_apply_vendor_advance: true,
      active_assigned_project_count: 0,
    },
    filters: {
      month: "2026-11",
      project_id: null,
      accountant_ref: null,
      vendor_id: null,
      contract_type: "all",
    },
    totals: {
      project_revenue_status: "MISSING_CANONICAL_SOURCE",
      project_revenue_minor: null,
      project_accountant_book_count: 3,
      sub_ledger_count: 3,
      obligations_in_month_minor: "15000000",
      paid_in_month_minor: "10000000",
      advanced_in_month_minor: "3500000",
      advance_offset_in_month_minor: "2000000",
      paid_and_advanced_in_month_minor: "13500000",
      closing_payable_minor: "5000000",
      closing_advance_minor: "1000000",
    },
    project_accountant_summaries: [
      {
        project_id: "=PRJ_FORMULA",
        project_display_name: "+Dự án Miền Bắc",
        project_active: true,
        accountant_ref: ACC_A_ID,
        responsible_accountant_display_name: "  @Kế toán A",
        contract_type: "SEASONAL",
        is_currently_assigned: true,
        project_revenue_status: "MISSING_CANONICAL_SOURCE",
        project_revenue_minor: null,
        vendor_count: 2,
        obligations_in_month_minor: "15000000",
        paid_in_month_minor: "10000000",
        advanced_in_month_minor: "3500000",
        advance_offset_in_month_minor: "2000000",
        paid_and_advanced_in_month_minor: "13500000",
        closing_payable_minor: "5000000",
        closing_advance_minor: "1000000",
        in_month_entry_count: 4,
      },
      {
        project_id: "PRJ_SOUTH",
        project_display_name: "Dự án Miền Nam",
        project_active: true,
        accountant_ref: ACC_A_ID,
        responsible_accountant_display_name: "Kế toán B",
        contract_type: "OFFICIAL",
        is_currently_assigned: false,
        project_revenue_status: "MISSING_CANONICAL_SOURCE",
        project_revenue_minor: null,
        vendor_count: 1,
        obligations_in_month_minor: "0",
        paid_in_month_minor: "0",
        advanced_in_month_minor: "0",
        advance_offset_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "0",
        closing_payable_minor: "0",
        closing_advance_minor: "0",
        in_month_entry_count: 0,
      },
      {
        project_id: "PRJ_OLD",
        project_display_name: "Dự án Cũ",
        project_active: false,
        accountant_ref: ACC_A_ID,
        responsible_accountant_display_name: "Kế toán C",
        contract_type: "UNCLASSIFIED",
        is_currently_assigned: false,
        project_revenue_status: "MISSING_CANONICAL_SOURCE",
        project_revenue_minor: null,
        vendor_count: 1,
        obligations_in_month_minor: "0",
        paid_in_month_minor: "0",
        advanced_in_month_minor: "0",
        advance_offset_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "0",
        closing_payable_minor: "0",
        closing_advance_minor: "0",
        in_month_entry_count: 1,
      },
    ],
    rows: [
      {
        project_id: "=PRJ_FORMULA",
        project_display_name: "+Dự án Miền Bắc",
        project_active: true,
        accountant_ref: ACC_A_ID,
        responsible_accountant_display_name: "  @Kế toán A",
        contract_type: "SEASONAL",
        is_currently_assigned: true,
        vendor_id: "=SUM(A1)",
        vendor_display_name: "-Công ty Vendor A",
        vendor_active: true,
        project_revenue_status: "MISSING_CANONICAL_SOURCE",
        project_revenue_minor: null,
        balance_before_month_minor: "-2500000",
        opening_payable_in_month_minor: "0",
        opening_advance_in_month_minor: "2500000",
        obligations_in_month_minor: "15000000",
        paid_in_month_minor: "10000000",
        advanced_in_month_minor: "3500000",
        advance_offset_in_month_minor: "2000000",
        paid_and_advanced_in_month_minor: "13500000",
        net_change_in_month_minor: "-500000",
        closing_balance_minor: "-1000000",
        closing_direction: "ADVANCE",
        closing_payable_minor: "0",
        closing_advance_minor: "1000000",
        current_balance_minor: "-1000000",
        in_month_entry_count: 3,
        total_entry_count: 5,
      },
      {
        project_id: "PRJ_SOUTH",
        project_display_name: "Dự án Miền Nam",
        project_active: true,
        accountant_ref: ACC_A_ID,
        responsible_accountant_display_name: "Kế toán B",
        contract_type: "OFFICIAL",
        is_currently_assigned: false,
        vendor_id: "VND_PAYABLE",
        vendor_display_name: "Vendor Phải Trả",
        vendor_active: true,
        project_revenue_status: "MISSING_CANONICAL_SOURCE",
        project_revenue_minor: null,
        balance_before_month_minor: "2000000",
        opening_payable_in_month_minor: "6579716031",
        opening_advance_in_month_minor: "0",
        obligations_in_month_minor: "3000000",
        paid_in_month_minor: "0",
        advanced_in_month_minor: "0",
        advance_offset_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "0",
        net_change_in_month_minor: "3000000",
        closing_balance_minor: "5000000",
        closing_direction: "PAYABLE",
        closing_payable_minor: "5000000",
        closing_advance_minor: "0",
        current_balance_minor: "5000000",
        in_month_entry_count: 1,
        total_entry_count: 2,
      },
      {
        project_id: "PRJ_OLD",
        project_display_name: "Dự án Cũ",
        project_active: false,
        accountant_ref: ACC_A_ID,
        responsible_accountant_display_name: "Kế toán C",
        contract_type: "UNCLASSIFIED",
        is_currently_assigned: false,
        vendor_id: "VND_ZERO",
        vendor_display_name: "Vendor Cân Bằng",
        vendor_active: true,
        project_revenue_status: "MISSING_CANONICAL_SOURCE",
        project_revenue_minor: null,
        balance_before_month_minor: "0",
        opening_payable_in_month_minor: "0",
        opening_advance_in_month_minor: "0",
        obligations_in_month_minor: "0",
        paid_in_month_minor: "0",
        advanced_in_month_minor: "0",
        advance_offset_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "0",
        net_change_in_month_minor: "0",
        closing_balance_minor: "0",
        closing_direction: "BALANCED",
        closing_payable_minor: "0",
        closing_advance_minor: "0",
        current_balance_minor: "0",
        in_month_entry_count: 0,
        total_entry_count: 1,
      },
    ],
    legacy_unallocated_rows: [],
  };

  const bytes = await buildVendorFinanceMonthlyReportExportXlsx(sampleReport);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes));

  assert.equal(wb.worksheets.length, 2);
  assert.equal(wb.worksheets[0].name, VENDOR_FINANCE_MONTHLY_SUMMARY_SHEET_NAME);
  assert.equal(wb.worksheets[1].name, VENDOR_FINANCE_MONTHLY_DETAIL_SHEET_NAME);

  const summarySheet = wb.worksheets[0];
  const detailSheet = wb.worksheets[1];
  assert.equal(summarySheet.rowCount, 1 + sampleReport.project_accountant_summaries.length);
  assert.equal(detailSheet.rowCount, 1 + sampleReport.rows.length);

  const summaryHeaders = VENDOR_FINANCE_MONTHLY_SUMMARY_EXPORT_COLUMNS.map((_, idx) =>
    String(summarySheet.getRow(1).getCell(idx + 1).value ?? ""),
  );
  assert.deepEqual(
    summaryHeaders,
    VENDOR_FINANCE_MONTHLY_SUMMARY_EXPORT_COLUMNS.map((c) => c.header),
  );
  assert.equal(summaryHeaders.some((h) => h.toLowerCase().includes("doanh thu")), false);

  const detailHeaders = VENDOR_FINANCE_MONTHLY_DETAIL_EXPORT_COLUMNS.map((_, idx) =>
    String(detailSheet.getRow(1).getCell(idx + 1).value ?? ""),
  );
  assert.deepEqual(
    detailHeaders,
    VENDOR_FINANCE_MONTHLY_DETAIL_EXPORT_COLUMNS.map((c) => c.header),
  );
  assert.equal(detailSheet.getRow(1).getCell(12).value, "Mở sổ nợ trong kỳ (VND)");
  assert.equal(detailSheet.getRow(1).getCell(13).value, "Mở sổ ứng trong kỳ (VND)");
  assert.equal(detailHeaders.some((h) => h.toLowerCase().includes("doanh thu")), false);

  // Summary rows check: formula sanitization, labels, numeric cells
  const sumRow1 = summarySheet.getRow(2);
  assert.equal(sumRow1.getCell(1).value, 1);
  assert.equal(sumRow1.getCell(1).numFmt, "#,##0");
  assert.equal(sumRow1.getCell(2).value, "'=PRJ_FORMULA");
  assert.equal(sumRow1.getCell(2).numFmt, "@");
  assert.equal(sumRow1.getCell(3).value, "'+Dự án Miền Bắc");
  assert.equal(sumRow1.getCell(4).value, "Thời vụ");
  assert.equal(sumRow1.getCell(5).value, "'  @Kế toán A");
  assert.equal(sumRow1.getCell(6).value, "Đang phụ trách");
  assert.equal(sumRow1.getCell(7).value, 2);
  assert.equal(sumRow1.getCell(8).value, 15000000);
  assert.equal(sumRow1.getCell(8).numFmt, "#,##0");
  assert.equal(sumRow1.getCell(9).value, 13500000);
  assert.equal(sumRow1.getCell(10).value, 10000000);
  assert.equal(sumRow1.getCell(11).value, 3500000);
  assert.equal(sumRow1.getCell(12).value, 2000000);
  assert.equal(sumRow1.getCell(13).value, 5000000);
  assert.equal(sumRow1.getCell(14).value, 1000000);
  assert.equal(sumRow1.getCell(15).value, "Không quá hạn");
  assert.equal(sumRow1.getCell(16).value, 0);
  assert.equal(sumRow1.getCell(17).value, 0);
  assert.equal(sumRow1.getCell(18).value, 4);

  assert.equal(summarySheet.getRow(3).getCell(4).value, "Chính thức");
  assert.equal(summarySheet.getRow(3).getCell(6).value, "Sổ kỳ trước");
  assert.equal(summarySheet.getRow(4).getCell(4).value, "Chưa phân loại");

  // Detail row 1 check: negative numbers preserved as real JS numbers (not prefixed by ') + formula injection neutralized on text
  const detRow1 = detailSheet.getRow(2);
  assert.equal(detRow1.getCell(1).value, 1);
  assert.equal(detRow1.getCell(2).value, "'=PRJ_FORMULA");
  assert.equal(detRow1.getCell(6).value, "Vendor");
  assert.equal(detRow1.getCell(7).value, "'=SUM(A1)");
  assert.equal(detRow1.getCell(7).numFmt, "@");
  assert.equal(detRow1.getCell(8).value, "'-Công ty Vendor A");
  assert.equal(detRow1.getCell(9).value, "Chưa phân loại");
  assert.equal(detRow1.getCell(10).value, "Thời vụ");
  assert.equal(detRow1.getCell(11).value, -2500000);
  assert.equal(detRow1.getCell(11).numFmt, "#,##0");
  assert.equal(detRow1.getCell(12).value, 0);
  assert.equal(typeof detRow1.getCell(12).value, "number");
  assert.equal(detRow1.getCell(12).numFmt, "#,##0");
  assert.equal(detRow1.getCell(13).value, 2500000);
  assert.equal(typeof detRow1.getCell(13).value, "number");
  assert.equal(detRow1.getCell(13).numFmt, "#,##0");
  assert.equal(detRow1.getCell(14).value, 15000000);
  assert.equal(detRow1.getCell(15).value, 13500000);
  assert.equal(detRow1.getCell(16).value, 10000000);
  assert.equal(detRow1.getCell(17).value, 3500000);
  assert.equal(detRow1.getCell(18).value, 2000000);
  assert.equal(detRow1.getCell(19).value, -1000000);
  assert.equal(detRow1.getCell(19).numFmt, "#,##0");
  assert.equal(detRow1.getCell(20).value, "Đang dư ứng");
  assert.equal(detRow1.getCell(21).value, 0);
  assert.equal(detRow1.getCell(22).value, 1000000);
  assert.equal(detRow1.getCell(23).value, "Không quá hạn");
  assert.equal(detRow1.getCell(24).value, 0);
  assert.equal(detRow1.getCell(25).value, 0);
  assert.equal(detRow1.getCell(26).value, 3);

  assert.equal(detailSheet.getRow(3).getCell(12).value, 6579716031);
  assert.equal(typeof detailSheet.getRow(3).getCell(12).value, "number");
  assert.equal(detailSheet.getRow(3).getCell(12).numFmt, "#,##0");
  assert.equal(detailSheet.getRow(3).getCell(13).value, 0);
  assert.equal(typeof detailSheet.getRow(3).getCell(13).value, "number");
  assert.equal(detailSheet.getRow(3).getCell(13).numFmt, "#,##0");
  assert.equal(detailSheet.getRow(3).getCell(20).value, "Còn phải trả");
  assert.equal(detailSheet.getRow(4).getCell(20).value, "Cân bằng (0 ₫)");

  // Empty-row fallback produces 2 valid header-only sheets
  const emptyBytes = await buildVendorFinanceMonthlyReportExportXlsx({
    ...sampleReport,
    project_accountant_summaries: [],
    rows: [],
  });
  const emptyWb = new ExcelJS.Workbook();
  await emptyWb.xlsx.load(Buffer.from(emptyBytes));
  assert.equal(emptyWb.worksheets.length, 2);
  assert.equal(emptyWb.worksheets[0].rowCount, 1);
  assert.equal(emptyWb.worksheets[1].rowCount, 1);
});

test("Monthly report XLSX builder preserves Excel 15-digit numeric precision vs exact >15-digit integer strings (incl. negatives beyond MAX_SAFE_INTEGER) and formula-safe text", async () => {
  const boundaryReport = {
    authorization_date: "2026-11-26",
    allowed_actions: {
      visibility_scope: "ALL",
      can_view: true,
      can_record: true,
      can_reconcile: true,
      can_manage_project_assignments: false,
      can_view_shared_advance: true,
      can_fund_vendor_advance: false,
      can_record_vendor_refund: false,
      can_apply_vendor_advance: true,
      active_assigned_project_count: 0,
    },
    filters: {
      month: "2026-11",
      project_id: null,
      accountant_ref: null,
      vendor_id: null,
      contract_type: "all",
    },
    totals: {
      project_revenue_status: "MISSING_CANONICAL_SOURCE",
      project_revenue_minor: null,
      project_accountant_book_count: 2,
      sub_ledger_count: 2,
      obligations_in_month_minor: "999999999999999",
      paid_in_month_minor: "1000000000000001",
      advanced_in_month_minor: "15000000",
      advance_offset_in_month_minor: "0",
      paid_and_advanced_in_month_minor: "1000000015000001",
      closing_payable_minor: "999999999999999",
      closing_advance_minor: "9007199254740993",
    },
    project_accountant_summaries: [
      {
        project_id: "=1+1",
        project_display_name: "-Tên dự án công thức",
        project_active: true,
        accountant_ref: ACC_A_ID,
        responsible_accountant_display_name: "+Kế toán",
        contract_type: "SEASONAL",
        is_currently_assigned: true,
        project_revenue_status: "MISSING_CANONICAL_SOURCE",
        project_revenue_minor: null,
        vendor_count: 1,
        obligations_in_month_minor: "999999999999999",
        paid_and_advanced_in_month_minor: "1000000000000000",
        paid_in_month_minor: "1000000000000001",
        advanced_in_month_minor: "15000000",
        advance_offset_in_month_minor: "-999999999999999",
        closing_payable_minor: "9007199254740993",
        closing_advance_minor: "0",
        in_month_entry_count: 4,
      },
    ],
    rows: [
      {
        project_id: "=1+1",
        project_display_name: "-Tên dự án công thức",
        project_active: true,
        accountant_ref: ACC_A_ID,
        responsible_accountant_display_name: "+Kế toán",
        contract_type: "SEASONAL",
        is_currently_assigned: true,
        vendor_id: "VND_BOUNDARY",
        vendor_display_name: "@Vendor Formula",
        vendor_active: true,
        project_revenue_status: "MISSING_CANONICAL_SOURCE",
        project_revenue_minor: null,
        balance_before_month_minor: "-9007199254740993",
        opening_payable_in_month_minor: "1000000000000001",
        opening_advance_in_month_minor: "9007199254740993",
        obligations_in_month_minor: "999999999999999",
        paid_and_advanced_in_month_minor: "1000000000000001",
        paid_in_month_minor: "1000000000000000",
        advanced_in_month_minor: "-2500000",
        advance_offset_in_month_minor: "-1000000000000000",
        net_change_in_month_minor: "0",
        closing_balance_minor: "-9223372036854775808",
        closing_direction: "ADVANCE",
        closing_payable_minor: "-1000000000000001",
        closing_advance_minor: "15000000",
        current_balance_minor: "-9223372036854775808",
        in_month_entry_count: 5,
        total_entry_count: 5,
      },
      {
        project_id: "PRJ_NUM_SAFE16",
        project_display_name: "Dự án Số JS Safe 16",
        project_active: true,
        accountant_ref: ACC_A_ID,
        responsible_accountant_display_name: "Kế toán Thuần",
        contract_type: "OFFICIAL",
        is_currently_assigned: false,
        vendor_id: "VND_NUM",
        vendor_display_name: "Vendor Thường",
        vendor_active: true,
        project_revenue_status: "MISSING_CANONICAL_SOURCE",
        project_revenue_minor: null,
        balance_before_month_minor: "-999999999999999",
        opening_payable_in_month_minor: "999999999999999",
        opening_advance_in_month_minor: "2500000",
        obligations_in_month_minor: "0",
        paid_and_advanced_in_month_minor: 1000000000000001,
        paid_in_month_minor: -1000000000000001,
        advanced_in_month_minor: "15000000",
        advance_offset_in_month_minor: "0",
        net_change_in_month_minor: "0",
        closing_balance_minor: "-2500000",
        closing_direction: "ADVANCE",
        closing_payable_minor: "0",
        closing_advance_minor: "2500000",
        current_balance_minor: "-2500000",
        in_month_entry_count: 0,
        total_entry_count: 1,
      },
    ],
    legacy_unallocated_rows: [],
  };

  const bytes = await buildVendorFinanceMonthlyReportExportXlsx(boundaryReport);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes));

  const sumRow = wb.worksheets[0].getRow(2);
  // Formula-like text cells still neutralized with leading '
  assert.equal(sumRow.getCell(2).value, "'=1+1");
  assert.equal(sumRow.getCell(2).numFmt, "@");
  assert.equal(sumRow.getCell(3).value, "'-Tên dự án công thức");
  assert.equal(sumRow.getCell(3).numFmt, "@");
  assert.equal(sumRow.getCell(5).value, "'+Kế toán");
  assert.equal(sumRow.getCell(5).numFmt, "@");

  // 15-digit boundary & normal ints remain numeric cells
  assert.equal(sumRow.getCell(8).value, 999999999999999);
  assert.equal(typeof sumRow.getCell(8).value, "number");
  assert.equal(sumRow.getCell(8).numFmt, "#,##0");
  assert.equal(sumRow.getCell(11).value, 15000000);
  assert.equal(typeof sumRow.getCell(11).value, "number");
  assert.equal(sumRow.getCell(11).numFmt, "#,##0");
  assert.equal(sumRow.getCell(12).value, -999999999999999);
  assert.equal(typeof sumRow.getCell(12).value, "number");
  assert.equal(sumRow.getCell(12).numFmt, "#,##0");
  assert.equal(sumRow.getCell(14).value, 0);
  assert.equal(sumRow.getCell(14).numFmt, "#,##0");

  // 16-digit boundary and >MAX_SAFE_INTEGER ints written as exact strings (no leading ')
  assert.equal(sumRow.getCell(9).value, "1000000000000000");
  assert.equal(typeof sumRow.getCell(9).value, "string");
  assert.equal(sumRow.getCell(9).numFmt, "@");
  assert.equal(sumRow.getCell(10).value, "1000000000000001");
  assert.equal(typeof sumRow.getCell(10).value, "string");
  assert.equal(sumRow.getCell(10).numFmt, "@");
  assert.equal(sumRow.getCell(13).value, "9007199254740993");
  assert.equal(typeof sumRow.getCell(13).value, "string");
  assert.equal(sumRow.getCell(13).numFmt, "@");

  const boundaryDetailSheet = wb.worksheets[1];
  assert.equal(boundaryDetailSheet.getRow(1).getCell(12).value, "Mở sổ nợ trong kỳ (VND)");
  assert.equal(boundaryDetailSheet.getRow(1).getCell(13).value, "Mở sổ ứng trong kỳ (VND)");
  assert.equal(boundaryDetailSheet.columnCount, 31);

  const detRow1 = boundaryDetailSheet.getRow(2);
  assert.equal(detRow1.getCell(2).value, "'=1+1");
  assert.equal(detRow1.getCell(3).value, "'-Tên dự án công thức");
  assert.equal(detRow1.getCell(4).value, "'+Kế toán");
  assert.equal(detRow1.getCell(8).value, "'@Vendor Formula");
  assert.equal(detRow1.getCell(8).numFmt, "@");

  // Explicit T0 repro values: -9007199254740993 (no leading apostrophe!) & 1000000000000001 (string, not number!)
  assert.equal(detRow1.getCell(11).value, "-9007199254740993");
  assert.equal(typeof detRow1.getCell(11).value, "string");
  assert.equal(detRow1.getCell(11).numFmt, "@");
  assert.equal(detRow1.getCell(12).value, "1000000000000001");
  assert.equal(typeof detRow1.getCell(12).value, "string");
  assert.equal(detRow1.getCell(12).numFmt, "@");
  assert.equal(detRow1.getCell(13).value, "9007199254740993");
  assert.equal(typeof detRow1.getCell(13).value, "string");
  assert.equal(detRow1.getCell(13).numFmt, "@");
  assert.equal(detRow1.getCell(14).value, 999999999999999);
  assert.equal(detRow1.getCell(14).numFmt, "#,##0");
  assert.equal(detRow1.getCell(15).value, "1000000000000001");
  assert.equal(typeof detRow1.getCell(15).value, "string");
  assert.equal(detRow1.getCell(15).numFmt, "@");
  assert.equal(detRow1.getCell(16).value, "1000000000000000");
  assert.equal(detRow1.getCell(16).numFmt, "@");
  assert.equal(detRow1.getCell(17).value, -2500000);
  assert.equal(typeof detRow1.getCell(17).value, "number");
  assert.equal(detRow1.getCell(17).numFmt, "#,##0");
  assert.equal(detRow1.getCell(18).value, "-1000000000000000");
  assert.equal(detRow1.getCell(18).numFmt, "@");
  assert.equal(detRow1.getCell(19).value, "-9223372036854775808");
  assert.equal(typeof detRow1.getCell(19).value, "string");
  assert.equal(detRow1.getCell(19).numFmt, "@");
  assert.equal(detRow1.getCell(21).value, "-1000000000000001");
  assert.equal(detRow1.getCell(21).numFmt, "@");
  assert.equal(detRow1.getCell(22).value, 15000000);
  assert.equal(detRow1.getCell(22).numFmt, "#,##0");

  const detRow2 = boundaryDetailSheet.getRow(3);
  assert.equal(detRow2.getCell(11).value, -999999999999999);
  assert.equal(typeof detRow2.getCell(11).value, "number");
  assert.equal(detRow2.getCell(11).numFmt, "#,##0");
  assert.equal(detRow2.getCell(12).value, 999999999999999);
  assert.equal(typeof detRow2.getCell(12).value, "number");
  assert.equal(detRow2.getCell(12).numFmt, "#,##0");
  assert.equal(detRow2.getCell(13).value, 2500000);
  assert.equal(typeof detRow2.getCell(13).value, "number");
  assert.equal(detRow2.getCell(13).numFmt, "#,##0");
  assert.equal(detRow2.getCell(14).value, 0);
  assert.equal(detRow2.getCell(14).numFmt, "#,##0");
  assert.equal(detRow2.getCell(15).value, "1000000000000001");
  assert.equal(typeof detRow2.getCell(15).value, "string");
  assert.equal(detRow2.getCell(15).numFmt, "@");
  assert.equal(detRow2.getCell(16).value, "-1000000000000001");
  assert.equal(typeof detRow2.getCell(16).value, "string");
  assert.equal(detRow2.getCell(16).numFmt, "@");
  assert.equal(detRow2.getCell(19).value, -2500000);
  assert.equal(detRow2.getCell(19).numFmt, "#,##0");
});

test("handleGetExportVendorFinanceMonthlyReport: filter pass-through, security headers, auth/query guards, PROJECT_SCOPED enforcement, and 503 failure handling", async () => {
  const { repository, calls } = makeMockRepository();
  const fullAdminDeps = {
    resolveSession: async () => makeSession(),
    repository,
  };

  // 1. Disabled feature flag -> 404
  const offRes = await handleGetExportVendorFinanceMonthlyReport(
    new Request(`${ORIGIN}/api/vendor-finance/reports/monthly/export?month=2026-11`),
    "false",
    fullAdminDeps,
  );
  assert.equal(offRes.status, 404);

  // 2. Spoofed authority header -> 400 CLIENT_AUTHORITY_FIELD_FORBIDDEN
  const spoofRes = await handleGetExportVendorFinanceMonthlyReport(
    new Request(`${ORIGIN}/api/vendor-finance/reports/monthly/export?month=2026-11`, {
      headers: { "x-authority-source": "full_admin" },
    }),
    "true",
    fullAdminDeps,
  );
  assert.equal(spoofRes.status, 400);
  assert.deepEqual(await spoofRes.json(), { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" });

  // 3. Invalid query params -> 422 invalid month / 400 unknown query param
  const badMonthRes = await handleGetExportVendorFinanceMonthlyReport(
    new Request(`${ORIGIN}/api/vendor-finance/reports/monthly/export?month=2026-13`),
    "true",
    fullAdminDeps,
  );
  assert.equal(badMonthRes.status, 422);
  assert.deepEqual(await badMonthRes.json(), { ok: false, code: "VENDOR_FINANCE_DATE_INVALID" });

  const extraQueryRes = await handleGetExportVendorFinanceMonthlyReport(
    new Request(`${ORIGIN}/api/vendor-finance/reports/monthly/export?month=2026-11&foo=bar`),
    "true",
    fullAdminDeps,
  );
  assert.equal(extraQueryRes.status, 400);
  assert.deepEqual(await extraQueryRes.json(), { ok: false, code: "VENDOR_FINANCE_QUERY_INVALID" });

  // 4. Unauthenticated -> 401; access denied -> 403
  const unauthRes = await handleGetExportVendorFinanceMonthlyReport(
    new Request(`${ORIGIN}/api/vendor-finance/reports/monthly/export?month=2026-11`),
    "true",
    {
      resolveSession: async () => makeSession({ unauthenticated: true }),
      repository,
    },
  );
  assert.equal(unauthRes.status, 401);
  assert.deepEqual(await unauthRes.json(), { ok: false, code: "UNAUTHENTICATED" });

  const deniedRepo = makeMockRepository({
    actorAccess: {
      authorization_date: "2026-11-26",
      allowed: false,
      can_view: false,
      can_record: false,
      can_reconcile: false,
      can_manage_project_assignments: false,
      visibility_scope: "NONE",
      record_scope: "NONE",
      reconcile_scope: "NONE",
      global_role_code: null,
      active_assigned_project_count: 0,
      authority_source: "none",
    },
  });
  const deniedRes = await handleGetExportVendorFinanceMonthlyReport(
    new Request(`${ORIGIN}/api/vendor-finance/reports/monthly/export?month=2026-11`),
    "true",
    {
      resolveSession: async () => makeSession({ capabilities: [], scopes: [] }),
      repository: deniedRepo.repository,
    },
  );
  assert.equal(deniedRes.status, 403);
  assert.deepEqual(await deniedRes.json(), { ok: false, code: "VENDOR_FINANCE_ACCESS_DENIED" });

  // 5. Filter pass-through & response headers + readable workbook
  const exportUrl =
    `${ORIGIN}/api/vendor-finance/reports/monthly/export` +
    `?month=2026-11&project_id=${PROJECT_ID}&accountant_ref=${ACC_A_ID}&vendor_id=VND_ALPHA&contract_type=SEASONAL`;
  const okRes = await handleGetExportVendorFinanceMonthlyReport(
    new Request(exportUrl),
    "true",
    fullAdminDeps,
  );
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("content-type"), VENDOR_FINANCE_EXPORT_XLSX_CONTENT_TYPE);
  assert.equal(
    okRes.headers.get("content-disposition"),
    'attachment; filename="bao-cao-cong-no-vendor-2026-11.xlsx"',
  );
  assert.equal(okRes.headers.get("cache-control"), "private, no-store");
  assert.equal(okRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(okRes.headers.get("referrer-policy"), "no-referrer");

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [
    "getMonthlyReport",
    {
      auth_subject: AUTH_ID,
      app_user_id: APP_ID,
      month: "2026-11",
      period_id: null,
      from_date: null,
      to_date: null,
      project_id: PROJECT_ID,
      accountant_ref: ACC_A_ID,
      vendor_id: "VND_ALPHA",
      partner_id: "VND_ALPHA",
      partner_kind: "ALL",
      tax_type: "all",
      contract_type: "SEASONAL",
      group_by: "partner",
    },
  ]);

  const okBytes = new Uint8Array(await okRes.arrayBuffer());
  assert.equal(okBytes[0], 0x50);
  assert.equal(okBytes[1], 0x4b);
  assert.equal(okBytes[2], 0x03);
  assert.equal(okBytes[3], 0x04);
  const okWb = new ExcelJS.Workbook();
  await okWb.xlsx.load(Buffer.from(okBytes));
  assert.equal(okWb.worksheets.length, 2);

  // 6. PROJECT_SCOPED accountant scope enforcement: 403 on unassigned project; assigned-only export succeeds
  const scopedRepo = makeMockRepository({
    actorAccess: {
      authorization_date: "2026-11-26",
      allowed: true,
      can_view: true,
      can_record: true,
      can_reconcile: true,
      can_manage_project_assignments: false,
      visibility_scope: "PROJECT_SCOPED",
      record_scope: "ASSIGNED_PROJECTS",
      reconcile_scope: "ASSIGNED_PROJECTS",
      global_role_code: null,
      active_assigned_project_count: 1,
      authority_source: "accounting_department",
    },
  });
  const scopedDeps = {
    resolveSession: async () => makeSession({ capabilities: [], scopes: [] }),
    repository: {
      ...scopedRepo.repository,
      async getMonthlyReport(input) {
        if (input.project_id && input.project_id !== PROJECT_ID) {
          return { ok: false, code: "VENDOR_FINANCE_PROJECT_ACCESS_DENIED" };
        }
        return {
          ok: true,
          data: {
            authorization_date: "2026-11-26",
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
              active_assigned_project_count: 1,
            },
            filters: {
              month: input.month,
              project_id: input.project_id,
              accountant_ref: input.accountant_ref,
              vendor_id: input.vendor_id,
              contract_type: input.contract_type ?? "all",
            },
            totals: {
              project_revenue_status: "MISSING_CANONICAL_SOURCE",
              project_revenue_minor: null,
              project_accountant_book_count: 1,
              sub_ledger_count: 1,
              obligations_in_month_minor: "5000000",
              paid_in_month_minor: "0",
              advanced_in_month_minor: "0",
              advance_offset_in_month_minor: "0",
              paid_and_advanced_in_month_minor: "0",
              closing_payable_minor: "5000000",
              closing_advance_minor: "0",
            },
            project_accountant_summaries: [
              {
                project_id: PROJECT_ID,
                project_display_name: "Dự án Miền Bắc",
                project_active: true,
                accountant_ref: ACC_A_ID,
                responsible_accountant_display_name: "Kế toán A",
                contract_type: "SEASONAL",
                is_currently_assigned: true,
                project_revenue_status: "MISSING_CANONICAL_SOURCE",
                project_revenue_minor: null,
                vendor_count: 1,
                obligations_in_month_minor: "5000000",
                paid_in_month_minor: "0",
                advanced_in_month_minor: "0",
                advance_offset_in_month_minor: "0",
                paid_and_advanced_in_month_minor: "0",
                closing_payable_minor: "5000000",
                closing_advance_minor: "0",
                in_month_entry_count: 1,
              },
            ],
            rows: [
              {
                project_id: PROJECT_ID,
                project_display_name: "Dự án Miền Bắc",
                project_active: true,
                accountant_ref: ACC_A_ID,
                responsible_accountant_display_name: "Kế toán A",
                contract_type: "SEASONAL",
                is_currently_assigned: true,
                vendor_id: "VND_ALPHA",
                vendor_display_name: "Vendor Alpha",
                vendor_active: true,
                project_revenue_status: "MISSING_CANONICAL_SOURCE",
                project_revenue_minor: null,
                balance_before_month_minor: "0",
                opening_payable_in_month_minor: "0",
                opening_advance_in_month_minor: "0",
                obligations_in_month_minor: "5000000",
                paid_in_month_minor: "0",
                advanced_in_month_minor: "0",
                advance_offset_in_month_minor: "0",
                paid_and_advanced_in_month_minor: "0",
                net_change_in_month_minor: "5000000",
                closing_balance_minor: "5000000",
                closing_direction: "PAYABLE",
                closing_payable_minor: "5000000",
                closing_advance_minor: "0",
                current_balance_minor: "5000000",
                in_month_entry_count: 1,
                total_entry_count: 1,
              },
            ],
            legacy_unallocated_rows: [],
          },
        };
      },
    },
  };

  const unassignedRes = await handleGetExportVendorFinanceMonthlyReport(
    new Request(`${ORIGIN}/api/vendor-finance/reports/monthly/export?month=2026-11&project_id=PRJ_OTHER`),
    "true",
    scopedDeps,
  );
  assert.equal(unassignedRes.status, 403);
  assert.deepEqual(await unassignedRes.json(), {
    ok: false,
    code: "VENDOR_FINANCE_PROJECT_ACCESS_DENIED",
  });

  const assignedRes = await handleGetExportVendorFinanceMonthlyReport(
    new Request(`${ORIGIN}/api/vendor-finance/reports/monthly/export?month=2026-11`),
    "true",
    scopedDeps,
  );
  assert.equal(assignedRes.status, 200);
  const assignedWb = new ExcelJS.Workbook();
  await assignedWb.xlsx.load(Buffer.from(await assignedRes.arrayBuffer()));
  assert.equal(assignedWb.worksheets[0].rowCount, 2);
  assert.equal(assignedWb.worksheets[0].getRow(2).getCell(2).value, PROJECT_ID);
  assert.equal(assignedWb.worksheets[1].rowCount, 2);
  assert.equal(assignedWb.worksheets[1].getRow(2).getCell(2).value, PROJECT_ID);

  // 7. Builder failure -> sanitized 503 VENDOR_FINANCE_UNAVAILABLE
  const logged = [];
  const origError = console.error;
  console.error = (...args) => logged.push(args.join(" "));
  try {
    const failRes = await handleGetExportVendorFinanceMonthlyReport(
      new Request(`${ORIGIN}/api/vendor-finance/reports/monthly/export?month=2026-11`),
      "true",
      {
        ...fullAdminDeps,
        buildMonthlyReportExportXlsx: async () => {
          throw new Error("Sensitive Vendor Secret 999999");
        },
      },
    );
    assert.equal(failRes.status, 503);
    assert.deepEqual(await failRes.json(), { ok: false, code: "VENDOR_FINANCE_UNAVAILABLE" });
    assert.equal(logged.some((line) => line.includes("Sensitive Vendor Secret")), false);
  } finally {
    console.error = origError;
  }
});

test("Finance v2: Accounting periods CRUD, can_manage_periods authz, HTTP 409 conflicts, CTV (COLLABORATOR) forwarding, and dual group_by XLSX reconciliation", async () => {
  // 1. Periods GET & POST / close / reopen + can_manage_periods enforcement
  const acctScopedRepo = makeMockRepository({
    actorAccess: {
      authorization_date: "2026-11-26",
      allowed: true,
      can_view: true,
      can_record: true,
      can_reconcile: true,
      can_manage_project_assignments: false,
      can_manage_periods: false,
      visibility_scope: "ASSIGNED_PROJECTS",
      record_scope: "ASSIGNED_PROJECTS",
    },
  });
  const scopedDeps = {
    resolveSession: async () => makeSession({ capabilities: [], scopes: [] }),
    repository: acctScopedRepo.repository,
  };
  const periodsGetRes = await handleGetVendorFinanceAccountingPeriods(
    new Request(`${ORIGIN}/api/vendor-finance/periods?status=OPEN`),
    "true",
    scopedDeps,
  );
  assert.equal(periodsGetRes.status, 200);

  // Project-scoped accountant cannot create/close/reopen periods -> 403 VENDOR_FINANCE_ADMIN_DENIED
  const createDeniedRes = await handlePostCreateAccountingPeriod(
    new Request(`${ORIGIN}/api/vendor-finance/periods`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        period_code: "2026-12",
        label: "Tháng 12/2026",
        start_date: "2026-12-01",
        end_date: "2026-12-31",
        idempotency_key: IDEM_1,
      }),
    }),
    "true",
    scopedDeps,
  );
  assert.equal(createDeniedRes.status, 403);
  assert.deepEqual(await createDeniedRes.json(), { ok: false, code: "VENDOR_FINANCE_ADMIN_DENIED" });

  // Project-scoped accountant cannot update or delete periods -> 403 VENDOR_FINANCE_ADMIN_DENIED
  const updateDeniedRes = await handlePostUpdateAccountingPeriod(
    new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/update`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        expected_version: 1,
        label: "Đổi tên",
        start_date: "2026-12-01",
        end_date: "2026-12-31",
        idempotency_key: IDEM_1,
      }),
    }),
    BATCH_ID,
    "true",
    scopedDeps,
  );
  assert.equal(updateDeniedRes.status, 403);
  assert.deepEqual(await updateDeniedRes.json(), { ok: false, code: "VENDOR_FINANCE_ADMIN_DENIED" });

  const deleteDeniedRes = await handlePostDeleteAccountingPeriod(
    new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/delete`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        expected_version: 1,
        idempotency_key: IDEM_1,
      }),
    }),
    BATCH_ID,
    "true",
    scopedDeps,
  );
  assert.equal(deleteDeniedRes.status, 403);
  assert.deepEqual(await deleteDeniedRes.json(), { ok: false, code: "VENDOR_FINANCE_ADMIN_DENIED" });

  // Full Admin succeeds creating (without period_code), updating, and deleting empty periods
  const okPeriodRepo = makeMockRepository();
  const okPeriodDeps = {
    resolveSession: async () => makeSession(),
    repository: okPeriodRepo.repository,
  };
  const createOkRes = await handlePostCreateAccountingPeriod(
    new Request(`${ORIGIN}/api/vendor-finance/periods`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        label: "Tháng 12/2026",
        start_date: "2026-12-01",
        end_date: "2026-12-31",
        idempotency_key: IDEM_1,
      }),
    }),
    "true",
    okPeriodDeps,
  );
  assert.equal(createOkRes.status, 201);
  const createOkJson = await createOkRes.json();
  assert.equal(createOkJson.data.period.period_code, "2026-12");

  const updateOkRes = await handlePostUpdateAccountingPeriod(
    new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/update`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        expected_version: 1,
        label: "Nửa đầu T12/2026",
        start_date: "2026-12-01",
        end_date: "2026-12-15",
        reason: "Chia kỳ",
        idempotency_key: IDEM_2,
      }),
    }),
    BATCH_ID,
    "true",
    okPeriodDeps,
  );
  assert.equal(updateOkRes.status, 200);
  const updateOkJson = await updateOkRes.json();
  assert.equal(updateOkJson.data.period.label, "Nửa đầu T12/2026");

  const deleteOkRes = await handlePostDeleteAccountingPeriod(
    new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/delete`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        expected_version: 2,
        reason: "Xóa kỳ rỗng",
        idempotency_key: IDEM_3,
      }),
    }),
    BATCH_ID,
    "true",
    okPeriodDeps,
  );
  assert.equal(deleteOkRes.status, 200);
  const deleteOkJson = await deleteOkRes.json();
  assert.equal(deleteOkJson.data.deleted_period_id, BATCH_ID);

  // ALL-scoped accounting manager / Full Admin succeeds and maps 409 conflicts cleanly
  const conflictRepo = makeMockRepository();
  const conflictDeps = {
    resolveSession: async () => makeSession(),
    repository: {
      ...conflictRepo.repository,
      async createAccountingPeriod() {
        return { ok: false, code: "FINANCE_PERIOD_OVERLAP" };
      },
      async updateAccountingPeriod() {
        return { ok: false, code: "FINANCE_PERIOD_DATES_LOCKED_BY_ENTRIES" };
      },
      async deleteAccountingPeriod() {
        return { ok: false, code: "FINANCE_PERIOD_NOT_EMPTY" };
      },
      async closeAccountingPeriod() {
        return { ok: false, code: "FINANCE_PERIOD_VERSION_CONFLICT" };
      },
      async reopenAccountingPeriod() {
        return { ok: false, code: "FINANCE_PERIOD_ALREADY_OPEN" };
      },
      async recordEntry() {
        return { ok: false, code: "FINANCE_PERIOD_CLOSED" };
      },
    },
  };

  assert.equal(
    (await handlePostCreateAccountingPeriod(
      new Request(`${ORIGIN}/api/vendor-finance/periods`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: JSON.stringify({
          period_code: "2026-12",
          label: "Tháng 12/2026",
          start_date: "2026-12-01",
          end_date: "2026-12-31",
          idempotency_key: IDEM_1,
        }),
      }),
      "true",
      conflictDeps,
    )).status,
    409,
  );
  assert.equal(
    (await handlePostUpdateAccountingPeriod(
      new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/update`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: JSON.stringify({
          expected_version: 1,
          label: "Đổi khoảng ngày",
          start_date: "2026-12-01",
          end_date: "2026-12-15",
          idempotency_key: IDEM_1,
        }),
      }),
      BATCH_ID,
      "true",
      conflictDeps,
    )).status,
    409,
  );
  assert.equal(
    (await handlePostDeleteAccountingPeriod(
      new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/delete`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: JSON.stringify({ expected_version: 1, idempotency_key: IDEM_1 }),
      }),
      BATCH_ID,
      "true",
      conflictDeps,
    )).status,
    409,
  );
  assert.equal(
    (await handlePostCloseAccountingPeriod(
      new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/close`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: JSON.stringify({ expected_version: 1, idempotency_key: IDEM_1 }),
      }),
      BATCH_ID,
      "true",
      conflictDeps,
    )).status,
    409,
  );
  assert.equal(
    (await handlePostReopenAccountingPeriod(
      new Request(`${ORIGIN}/api/vendor-finance/periods/${BATCH_ID}/reopen`, {
        method: "POST",
        headers: SAME_ORIGIN_POST_HEADERS,
        body: JSON.stringify({
          expected_version: 2,
          reason: "Điều chỉnh kỳ",
          idempotency_key: IDEM_1,
        }),
      }),
      BATCH_ID,
      "true",
      conflictDeps,
    )).status,
    409,
  );
  const closedEntryRes = await handlePostVendorFinanceEntry(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/CTV_MINH/entries`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({
        partner_kind: "COLLABORATOR",
        project_id: PROJECT_ID,
        period_id: PERIOD_ID,
        contract_type: "SEASONAL",
        entry_type: "DEBT_RECORDED",
        amount_minor: "1000000",
        effective_date: "2026-10-15",
        due_date: "2026-10-30",
        reference_document_no: "CTV-01",
        reason: "Ghi nợ CTV",
        idempotency_key: IDEM_1,
      }),
    }),
    "CTV_MINH",
    "true",
    conflictDeps,
  );
  assert.equal(closedEntryRes.status, 409);
  assert.deepEqual(await closedEntryRes.json(), { ok: false, code: "FINANCE_PERIOD_CLOSED" });

  // 2. Dual group_by XLSX export (group_by=partner & group_by=project) + CTV/Vendor + tax_type + overdue + non-project section
  const baseV2Report = {
    authorization_date: "2026-11-26",
    allowed_actions: {
      visibility_scope: "ALL",
      can_view: true,
      can_record: true,
      can_reconcile: true,
      can_manage_project_assignments: true,
      can_manage_periods: true,
      can_view_shared_advance: true,
      can_fund_vendor_advance: true,
      can_record_vendor_refund: true,
      can_apply_vendor_advance: true,
      active_assigned_project_count: 0,
    },
    period: {
      period_id: BATCH_ID,
      period_code: "2026-11",
      label: "Tháng 11/2026",
      status: "OPEN",
      start_date: "2026-11-01",
      end_date: "2026-11-30",
      month: "2026-11",
    },
    filters: {
      month: null,
      period_id: BATCH_ID,
      from_date: null,
      to_date: null,
      project_id: null,
      accountant_ref: null,
      vendor_id: null,
      partner_id: null,
      partner_kind: "ALL",
      tax_type: "all",
      contract_type: "all",
      group_by: "project",
    },
    totals: {
      project_revenue_status: "UNAVAILABLE",
      project_revenue_minor: null,
      project_accountant_book_count: 1,
      sub_ledger_count: 1,
      obligations_in_month_minor: "5000000",
      paid_in_month_minor: "1000000",
      advanced_in_month_minor: "0",
      advance_offset_in_month_minor: "0",
      paid_and_advanced_in_month_minor: "1000000",
      closing_payable_minor: "4000000",
      closing_advance_minor: "0",
      overdue_payable_minor: "4000000",
      overdue_entry_count: 1,
      shared_advance_closing_minor: "2500000",
    },
    project_accountant_summaries: [
      {
        project_id: PROJECT_ID,
        project_display_name: "Dự án Miền Bắc",
        project_active: true,
        accountant_ref: ACC_A_ID,
        responsible_accountant_display_name: "Trần Thị Kế Toán A",
        contract_type: "SEASONAL",
        is_currently_assigned: true,
        project_revenue_status: "UNAVAILABLE",
        project_revenue_minor: null,
        vendor_count: 1,
        partner_count: 1,
        obligations_in_month_minor: "5000000",
        paid_in_month_minor: "1000000",
        advanced_in_month_minor: "0",
        advance_offset_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "1000000",
        closing_payable_minor: "4000000",
        closing_advance_minor: "0",
        overdue_payable_minor: "4000000",
        overdue_entry_count: 1,
        in_month_entry_count: 2,
      },
    ],
    project_summaries: [
      {
        project_id: PROJECT_ID,
        project_display_name: "Dự án Miền Bắc",
        project_active: true,
        partner_count: 1,
        sub_ledger_count: 1,
        obligations_in_month_minor: "5000000",
        paid_in_month_minor: "1000000",
        advanced_in_month_minor: "0",
        advance_offset_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "1000000",
        closing_payable_minor: "4000000",
        closing_advance_minor: "0",
        overdue_payable_minor: "4000000",
        overdue_entry_count: 1,
        in_month_entry_count: 2,
      },
    ],
    partner_summaries: [
      {
        partner_kind: "COLLABORATOR",
        partner_id: "CTV_MINH",
        display_name: "Nguyễn Văn Minh",
        tax_type: "TNCN",
        sub_ledger_count: 1,
        obligations_in_month_minor: "5000000",
        paid_in_month_minor: "1000000",
        advanced_in_month_minor: "0",
        advance_offset_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "1000000",
        closing_payable_minor: "4000000",
        closing_advance_minor: "0",
        shared_advance_closing_minor: "2500000",
        overdue_payable_minor: "4000000",
        overdue_entry_count: 1,
        in_month_entry_count: 2,
      },
    ],
    rows: [
      {
        project_id: PROJECT_ID,
        project_display_name: "Dự án Miền Bắc",
        project_active: true,
        accountant_ref: ACC_A_ID,
        responsible_accountant_display_name: "Trần Thị Kế Toán A",
        contract_type: "SEASONAL",
        is_currently_assigned: true,
        partner_kind: "COLLABORATOR",
        partner_id: "CTV_MINH",
        vendor_id: "CTV_MINH",
        vendor_display_name: "Nguyễn Văn Minh",
        partner_display_name: "Nguyễn Văn Minh",
        vendor_active: true,
        partner_active: true,
        tax_type: "TNCN",
        project_revenue_status: "UNAVAILABLE",
        project_revenue_minor: null,
        balance_before_month_minor: "0",
        opening_payable_in_month_minor: "0",
        opening_advance_in_month_minor: "0",
        obligations_in_month_minor: "5000000",
        paid_in_month_minor: "1000000",
        advanced_in_month_minor: "0",
        advance_offset_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "1000000",
        net_change_in_month_minor: "4000000",
        closing_balance_minor: "4000000",
        closing_direction: "PAYABLE",
        closing_payable_minor: "4000000",
        closing_advance_minor: "0",
        overdue_payable_minor: "4000000",
        overdue_entry_count: 1,
        current_balance_minor: "4000000",
        in_month_entry_count: 2,
        total_entry_count: 2,
      },
    ],
    legacy_unallocated_rows: [
      {
        partner_kind: "VENDOR",
        partner_id: "VND_OLD",
        vendor_id: "VND_OLD",
        vendor_display_name: "Vendor Sổ Cũ",
        partner_display_name: "Vendor Sổ Cũ",
        vendor_active: true,
        tax_type: null,
        balance_before_month_minor: "100000",
        obligations_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "0",
        closing_balance_minor: "100000",
        closing_direction: "PAYABLE",
        overdue_payable_minor: "0",
        overdue_entry_count: 0,
        in_month_entry_count: 0,
      },
    ],
    shared_advance_rows: [
      {
        partner_kind: "COLLABORATOR",
        partner_id: "CTV_MINH",
        display_name: "Nguyễn Văn Minh",
        tax_type: "TNCN",
        opening_balance_minor: "0",
        funded_in_period_minor: "2500000",
        refunded_in_period_minor: "0",
        offset_in_period_minor: "0",
        closing_balance_minor: "2500000",
      },
    ],
  };

  const projectWb = new ExcelJS.Workbook();
  await projectWb.xlsx.load(Buffer.from(await buildVendorFinanceMonthlyReportExportXlsx(baseV2Report)));
  assert.ok(projectWb.getWorksheet(VENDOR_FINANCE_MONTHLY_PROJECT_SUMMARY_SHEET_NAME));
  assert.ok(projectWb.getWorksheet(VENDOR_FINANCE_MONTHLY_NON_PROJECT_SHEET_NAME));
  const detailSheet = projectWb.getWorksheet(VENDOR_FINANCE_MONTHLY_DETAIL_SHEET_NAME);
  assert.equal(detailSheet.getRow(2).getCell(6).value, "CTV");
  assert.equal(detailSheet.getRow(2).getCell(9).value, "TNCN");
  assert.equal(detailSheet.getRow(2).getCell(23).value, "Quá hạn");
  assert.equal(detailSheet.getRow(2).getCell(24).value, 4000000);
  assert.equal(detailSheet.getRow(2).getCell(25).value, 1);

  const partnerWb = new ExcelJS.Workbook();
  await partnerWb.xlsx.load(
    Buffer.from(
      await buildVendorFinanceMonthlyReportExportXlsx({
        ...baseV2Report,
        filters: { ...baseV2Report.filters, group_by: "partner" },
      }),
    ),
  );
  const partnerSheet = partnerWb.getWorksheet(VENDOR_FINANCE_MONTHLY_PARTNER_SUMMARY_SHEET_NAME);
  assert.ok(partnerSheet);
  assert.equal(partnerSheet.getRow(2).getCell(2).value, "CTV");
  assert.equal(partnerSheet.getRow(2).getCell(5).value, "TNCN");
  assert.equal(partnerSheet.getRow(2).getCell(15).value, "Quá hạn");
  assert.equal(partnerSheet.getRow(2).getCell(16).value, 4000000);
  const partnerNonProj = partnerWb.getWorksheet(VENDOR_FINANCE_MONTHLY_NON_PROJECT_SHEET_NAME);
  const projectNonProj = projectWb.getWorksheet(VENDOR_FINANCE_MONTHLY_NON_PROJECT_SHEET_NAME);
  assert.equal(partnerNonProj.getRow(2).getCell(1).value, projectNonProj.getRow(2).getCell(1).value);
  assert.equal(partnerNonProj.getRow(3).getCell(10).value, 2500000);
  assert.equal(projectNonProj.getRow(3).getCell(10).value, 2500000);
});

test("Cross-surface numeric reconciliation & as-of-date cross-period reversal (partner vs project XLSX + BI ledger)", async () => {
  // 1. BI ledger as-of-date payment in Dec 2026 reversed in Jan 2027:
  //    is_reversed_as_of=false even though reversed_by_entry_id exists, and can_reverse=false prevents double-reversal.
  const asOfRepo = makeMockRepository();
  const decPeriodId = BATCH_ID;
  const janPeriodId = "50000000-0000-4000-8000-000000000002";
  const decEntriesDeps = {
    resolveSession: async () => makeSession(),
    repository: {
      ...asOfRepo.repository,
      async listVendorEntries() {
        return {
          ok: true,
          data: {
            authorization_date: "2027-01-10",
            partner_kind: "VENDOR",
            partner_id: "VND_FIFO",
            vendor_id: "VND_FIFO",
            as_of_date: "2026-12-31",
            page_size: 25,
            has_more: false,
            next_cursor: null,
            entries: [
              sampleEntry({
                vendor_id: "VND_FIFO",
                partner_kind: "VENDOR",
                partner_id: "VND_FIFO",
                contract_type: "OFFICIAL",
                entry_type: "PAYMENT_RECORDED",
                document_kind: "PAYMENT_VOUCHER",
                document_no: "VFIN-2026-000105",
                amount_minor: "1800000",
                balance_before_minor: "5000000",
                balance_delta_minor: "-1800000",
                balance_after_minor: "3200000",
                effective_date: "2026-12-15",
                reason: "Pay Dec",
                reversed_by_entry_id: REV_ENTRY_ID,
                reversed_by_document_no: "VFIN-2027-000001",
                is_reversed_as_of: false,
                can_reverse: false,
              }),
            ],
          },
        };
      },
    },
  };
  const decEntriesRes = await handleGetVendorFinanceEntries(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_FIFO/entries?period_id=${decPeriodId}`),
    "VND_FIFO",
    "true",
    decEntriesDeps,
  );
  assert.equal(decEntriesRes.status, 200);
  const decEntriesBody = await decEntriesRes.json();
  assert.equal(decEntriesBody.ok, true);
  assert.equal(decEntriesBody.data.entries[0].is_reversed_as_of, false);
  assert.equal(decEntriesBody.data.entries[0].reversed_by_entry_id, REV_ENTRY_ID);
  assert.equal(decEntriesBody.data.entries[0].can_reverse, false);

  // 2. Two-period cross-period reversal dataset (Dec 2026 + Jan 2027) XLSX parity between group_by=partner & group_by=project
  function makePeriodReport({ periodId, periodCode, label, startDate, endDate, groupBy, openingPayable, obligations, paid, closingPayable, overduePayable, overdueCount, entryCount, sharedOpening, sharedFunded, sharedClosing }) {
    return {
      authorization_date: endDate,
      allowed_actions: {
        visibility_scope: "ALL",
        can_view: true,
        can_record: true,
        can_reconcile: true,
        can_manage_project_assignments: true,
        can_manage_periods: true,
        can_view_shared_advance: true,
        can_fund_vendor_advance: true,
        can_record_vendor_refund: true,
        can_apply_vendor_advance: true,
        active_assigned_project_count: 0,
      },
      period: {
        period_id: periodId,
        period_code: periodCode,
        label,
        status: "OPEN",
        start_date: startDate,
        end_date: endDate,
        month: periodCode,
      },
      filters: {
        month: null,
        period_id: periodId,
        from_date: null,
        to_date: null,
        project_id: null,
        accountant_ref: null,
        vendor_id: null,
        partner_id: null,
        partner_kind: "ALL",
        tax_type: "all",
        contract_type: "all",
        group_by: groupBy,
      },
      totals: {
        project_revenue_status: "UNAVAILABLE",
        project_revenue_minor: null,
        project_accountant_book_count: 1,
        sub_ledger_count: 1,
        obligations_in_month_minor: obligations,
        paid_in_month_minor: paid,
        advanced_in_month_minor: "0",
        advance_offset_in_month_minor: "0",
        paid_and_advanced_in_month_minor: paid,
        closing_payable_minor: closingPayable,
        closing_advance_minor: "0",
        overdue_payable_minor: overduePayable,
        overdue_entry_count: overdueCount,
        shared_advance_closing_minor: sharedClosing,
      },
      project_accountant_summaries: [
        {
          project_id: PROJECT_ID,
          project_display_name: "Dự án Miền Bắc",
          project_active: true,
          accountant_ref: ACC_A_ID,
          responsible_accountant_display_name: "Trần Thị Kế Toán A",
          contract_type: "OFFICIAL",
          is_currently_assigned: true,
          project_revenue_status: "UNAVAILABLE",
          project_revenue_minor: null,
          vendor_count: 1,
          partner_count: 1,
          obligations_in_month_minor: obligations,
          paid_in_month_minor: paid,
          advanced_in_month_minor: "0",
          advance_offset_in_month_minor: "0",
          paid_and_advanced_in_month_minor: paid,
          closing_payable_minor: closingPayable,
          closing_advance_minor: "0",
          overdue_payable_minor: overduePayable,
          overdue_entry_count: overdueCount,
          in_month_entry_count: entryCount,
        },
      ],
      project_summaries: [
        {
          project_id: PROJECT_ID,
          project_display_name: "Dự án Miền Bắc",
          project_active: true,
          partner_count: 1,
          sub_ledger_count: 1,
          obligations_in_month_minor: obligations,
          paid_in_month_minor: paid,
          advanced_in_month_minor: "0",
          advance_offset_in_month_minor: "0",
          paid_and_advanced_in_month_minor: paid,
          closing_payable_minor: closingPayable,
          closing_advance_minor: "0",
          overdue_payable_minor: overduePayable,
          overdue_entry_count: overdueCount,
          in_month_entry_count: entryCount,
        },
      ],
      partner_summaries: [
        {
          partner_kind: "VENDOR",
          partner_id: "VND_FIFO",
          display_name: "Vendor FIFO",
          tax_type: "VAT",
          sub_ledger_count: 1,
          obligations_in_month_minor: obligations,
          paid_in_month_minor: paid,
          advanced_in_month_minor: "0",
          advance_offset_in_month_minor: "0",
          paid_and_advanced_in_month_minor: paid,
          closing_payable_minor: closingPayable,
          closing_advance_minor: "0",
          shared_advance_closing_minor: sharedClosing,
          overdue_payable_minor: overduePayable,
          overdue_entry_count: overdueCount,
          in_month_entry_count: entryCount,
        },
      ],
      rows: [
        {
          project_id: PROJECT_ID,
          project_display_name: "Dự án Miền Bắc",
          project_active: true,
          accountant_ref: ACC_A_ID,
          responsible_accountant_display_name: "Trần Thị Kế Toán A",
          contract_type: "OFFICIAL",
          is_currently_assigned: true,
          partner_kind: "VENDOR",
          partner_id: "VND_FIFO",
          vendor_id: "VND_FIFO",
          vendor_display_name: "Vendor FIFO",
          partner_display_name: "Vendor FIFO",
          vendor_active: true,
          partner_active: true,
          tax_type: "VAT",
          project_revenue_status: "UNAVAILABLE",
          project_revenue_minor: null,
          balance_before_month_minor: openingPayable,
          opening_payable_in_month_minor: "0",
          opening_advance_in_month_minor: "0",
          obligations_in_month_minor: obligations,
          paid_in_month_minor: paid,
          advanced_in_month_minor: "0",
          advance_offset_in_month_minor: "0",
          paid_and_advanced_in_month_minor: paid,
          net_change_in_month_minor: String(Number(obligations) - Number(paid)),
          closing_balance_minor: closingPayable,
          closing_direction: "PAYABLE",
          closing_payable_minor: closingPayable,
          closing_advance_minor: "0",
          overdue_payable_minor: overduePayable,
          overdue_entry_count: overdueCount,
          current_balance_minor: closingPayable,
          in_month_entry_count: entryCount,
          total_entry_count: 6,
        },
      ],
      legacy_unallocated_rows: [],
      shared_advance_rows: [
        {
          partner_kind: "VENDOR",
          partner_id: "VND_FIFO",
          display_name: "Vendor FIFO",
          tax_type: "VAT",
          opening_balance_minor: sharedOpening,
          funded_in_period_minor: sharedFunded,
          refunded_in_period_minor: "0",
          offset_in_period_minor: "0",
          closing_balance_minor: sharedClosing,
        },
      ],
    };
  }

  const periodsSpec = [
    {
      periodId: decPeriodId,
      periodCode: "2026-12",
      label: "Kỳ 12/2026",
      startDate: "2026-12-01",
      endDate: "2026-12-31",
      openingPayable: "0",
      obligations: "5000000",
      paid: "1800000",
      closingPayable: "3200000",
      overduePayable: "1200000",
      overdueCount: 1,
      entryCount: 5,
      sharedOpening: "0",
      sharedFunded: "2500000",
      sharedClosing: "2500000",
    },
    {
      periodId: janPeriodId,
      periodCode: "2027-01",
      label: "Kỳ 01/2027",
      startDate: "2027-01-01",
      endDate: "2027-01-31",
      openingPayable: "3200000",
      obligations: "1800000",
      paid: "0",
      closingPayable: "5000000",
      overduePayable: "4500000",
      overdueCount: 3,
      entryCount: 1,
      sharedOpening: "2500000",
      sharedFunded: "0",
      sharedClosing: "2500000",
    },
  ];

  for (const spec of periodsSpec) {
    const partnerWb = new ExcelJS.Workbook();
    await partnerWb.xlsx.load(
      Buffer.from(
        await buildVendorFinanceMonthlyReportExportXlsx(
          makePeriodReport({ ...spec, groupBy: "partner" }),
        ),
      ),
    );
    const projectWb = new ExcelJS.Workbook();
    await projectWb.xlsx.load(
      Buffer.from(
        await buildVendorFinanceMonthlyReportExportXlsx(
          makePeriodReport({ ...spec, groupBy: "project" }),
        ),
      ),
    );

    const partnerSummaryRow = partnerWb.getWorksheet(VENDOR_FINANCE_MONTHLY_PARTNER_SUMMARY_SHEET_NAME).getRow(2);
    const projectSummaryRow = projectWb.getWorksheet(VENDOR_FINANCE_MONTHLY_PROJECT_SUMMARY_SHEET_NAME).getRow(2);
    const ktSummaryRow = projectWb.getWorksheet(VENDOR_FINANCE_MONTHLY_SUMMARY_SHEET_NAME).getRow(2);
    const partnerDetailRow = partnerWb.getWorksheet(VENDOR_FINANCE_MONTHLY_DETAIL_SHEET_NAME).getRow(2);
    const projectDetailRow = projectWb.getWorksheet(VENDOR_FINANCE_MONTHLY_DETAIL_SHEET_NAME).getRow(2);
    const partnerNonProj = partnerWb.getWorksheet(VENDOR_FINANCE_MONTHLY_NON_PROJECT_SHEET_NAME);
    const projectNonProj = projectWb.getWorksheet(VENDOR_FINANCE_MONTHLY_NON_PROJECT_SHEET_NAME);

    // Find the Section 3 "Tổng cộng" row dynamically by label in col 1
    let partnerTotalRow = null;
    let projectTotalRow = null;
    partnerNonProj.eachRow((r) => {
      if (r.getCell(1).value === "Tổng cộng") partnerTotalRow = r;
    });
    projectNonProj.eachRow((r) => {
      if (r.getCell(1).value === "Tổng cộng") projectTotalRow = r;
    });
    assert.ok(partnerTotalRow, `${spec.periodCode}: missing partner Tổng cộng row`);
    assert.ok(projectTotalRow, `${spec.periodCode}: missing project Tổng cộng row`);

    const expOpening = Number(spec.openingPayable);
    const expObl = Number(spec.obligations);
    const expPaid = Number(spec.paid);
    const expClosing = Number(spec.closingPayable);
    const expOverdue = Number(spec.overduePayable);
    const expOverdueCount = spec.overdueCount;
    const expSharedClosing = Number(spec.sharedClosing);

    // Conservation in detail row: opening + obligations - paid_and_advanced - advance_offset === closing
    assert.equal(
      Number(partnerDetailRow.getCell(11).value) +
        Number(partnerDetailRow.getCell(14).value) -
        Number(partnerDetailRow.getCell(15).value) -
        Number(partnerDetailRow.getCell(18).value),
      Number(partnerDetailRow.getCell(19).value),
    );

    // Exact numeric parity across Partner Summary, Project Summary, KT x Project Summary, Detail, and Totals
    for (const [label, actual] of [
      ["partnerSummary.obligations", partnerSummaryRow.getCell(7).value],
      ["projectSummary.obligations", projectSummaryRow.getCell(6).value],
      ["ktSummary.obligations", ktSummaryRow.getCell(8).value],
      ["partnerDetail.obligations", partnerDetailRow.getCell(14).value],
      ["projectDetail.obligations", projectDetailRow.getCell(14).value],
      ["partnerTotals.obligations", partnerTotalRow.getCell(2).value],
      ["projectTotals.obligations", projectTotalRow.getCell(2).value],
    ]) {
      assert.equal(actual, expObl, `${spec.periodCode} ${label}`);
    }

    for (const [label, actual] of [
      ["partnerSummary.paid", partnerSummaryRow.getCell(9).value],
      ["projectSummary.paid", projectSummaryRow.getCell(8).value],
      ["ktSummary.paid", ktSummaryRow.getCell(10).value],
      ["partnerDetail.paid", partnerDetailRow.getCell(16).value],
      ["projectDetail.paid", projectDetailRow.getCell(16).value],
      ["partnerTotals.paid", partnerTotalRow.getCell(4).value],
      ["projectTotals.paid", projectTotalRow.getCell(4).value],
    ]) {
      assert.equal(actual, expPaid, `${spec.periodCode} ${label}`);
    }

    for (const [label, actual] of [
      ["partnerSummary.closingPayable", partnerSummaryRow.getCell(12).value],
      ["projectSummary.closingPayable", projectSummaryRow.getCell(11).value],
      ["ktSummary.closingPayable", ktSummaryRow.getCell(13).value],
      ["partnerDetail.closingPayable", partnerDetailRow.getCell(21).value],
      ["projectDetail.closingPayable", projectDetailRow.getCell(21).value],
      ["partnerTotals.closingPayable", partnerTotalRow.getCell(7).value],
      ["projectTotals.closingPayable", projectTotalRow.getCell(7).value],
    ]) {
      assert.equal(actual, expClosing, `${spec.periodCode} ${label}`);
    }

    for (const [label, actual] of [
      ["partnerSummary.overduePayable", partnerSummaryRow.getCell(16).value],
      ["projectSummary.overduePayable", projectSummaryRow.getCell(14).value],
      ["ktSummary.overduePayable", ktSummaryRow.getCell(16).value],
      ["partnerDetail.overduePayable", partnerDetailRow.getCell(24).value],
      ["projectDetail.overduePayable", projectDetailRow.getCell(24).value],
      ["partnerTotals.overduePayable", partnerTotalRow.getCell(10).value],
      ["projectTotals.overduePayable", projectTotalRow.getCell(10).value],
    ]) {
      assert.equal(actual, expOverdue, `${spec.periodCode} ${label}`);
    }

    for (const [label, actual] of [
      ["partnerSummary.overdueCount", partnerSummaryRow.getCell(17).value],
      ["projectSummary.overdueCount", projectSummaryRow.getCell(15).value],
      ["ktSummary.overdueCount", ktSummaryRow.getCell(17).value],
      ["partnerDetail.overdueCount", partnerDetailRow.getCell(25).value],
      ["projectDetail.overdueCount", projectDetailRow.getCell(25).value],
      ["partnerTotals.overdueCount", partnerTotalRow.getCell(11).value],
      ["projectTotals.overdueCount", projectTotalRow.getCell(11).value],
    ]) {
      assert.equal(actual, expOverdueCount, `${spec.periodCode} ${label}`);
    }

    // Shared advance reconciliation across partner summary, Section 1 row, and Section 3 Totals
    assert.equal(partnerSummaryRow.getCell(14).value, expSharedClosing);
    assert.equal(partnerNonProj.getRow(3).getCell(10).value, expSharedClosing);
    assert.equal(projectNonProj.getRow(3).getCell(10).value, expSharedClosing);
    assert.equal(partnerTotalRow.getCell(9).value, expSharedClosing);
    assert.equal(projectTotalRow.getCell(9).value, expSharedClosing);
    assert.equal(partnerDetailRow.getCell(11).value, expOpening);
    assert.equal(projectDetailRow.getCell(11).value, expOpening);
  }
});

test("Finance v2 UAT R2: has_entries filter, group_by=project XLSX export & ExcelJS readback, and handlePostUpdatePartnerTaxType", async () => {
  // 1. Project export XLSX builder readback (uninitialized, nonzero, settled-to-0, BigInt >15-digit, formula neutralization)
  const projBytes = await buildVendorFinanceProjectExportXlsx([
    {
      project_id: "=PRJ_NZ",
      project_display_name: "+Dự án Có Dư Nợ",
      project_active: true,
      partner_count: 2,
      sub_ledger_count: 2,
      payable_total_minor: "9007199254740993",
      advance_total_minor: "0",
      overdue_payable_minor: "500000",
      overdue_entry_count: 1,
      entry_count: 3,
      last_effective_date: "2026-10-24",
    },
    {
      project_id: "PRJ_SETTLED",
      project_display_name: "Dự án Đã Tất Toán 0đ",
      project_active: true,
      partner_count: 1,
      sub_ledger_count: 1,
      payable_total_minor: "0",
      advance_total_minor: "0",
      overdue_payable_minor: "0",
      overdue_entry_count: 0,
      entry_count: 2,
      last_effective_date: "2026-10-20",
    },
    {
      project_id: "PRJ_UNINIT",
      project_display_name: "Dự án Chưa Phát Sinh",
      project_active: false,
      partner_count: 0,
      sub_ledger_count: 0,
      payable_total_minor: "0",
      advance_total_minor: "0",
      overdue_payable_minor: "0",
      overdue_entry_count: 0,
      entry_count: 0,
      last_effective_date: null,
    },
  ]);

  const projWb = new ExcelJS.Workbook();
  await projWb.xlsx.load(Buffer.from(projBytes));
  const projSheet = projWb.getWorksheet(VENDOR_FINANCE_EXPORT_PROJECTS_WORKSHEET_NAME);
  assert.ok(projSheet);
  assert.equal(projSheet.rowCount, 4);
  assert.deepEqual(
    VENDOR_FINANCE_EXPORT_PROJECT_COLUMNS.map((_, idx) =>
      String(projSheet.getRow(1).getCell(idx + 1).value ?? ""),
    ),
    VENDOR_FINANCE_EXPORT_PROJECT_COLUMNS.map((c) => c.header),
  );
  assert.equal(projSheet.getRow(2).getCell(2).value, "'=PRJ_NZ");
  assert.equal(projSheet.getRow(2).getCell(3).value, "'+Dự án Có Dư Nợ");
  assert.equal(projSheet.getRow(2).getCell(10).value, "9007199254740993");
  assert.equal(projSheet.getRow(2).getCell(12).value, "Quá hạn");
  assert.equal(projSheet.getRow(2).getCell(15).value, "3");
  assert.equal(projSheet.getRow(3).getCell(10).value, "0");
  assert.equal(projSheet.getRow(3).getCell(15).value, "2");
  assert.equal(projSheet.getRow(4).getCell(4).value, "Ngừng hoạt động");
  assert.equal(projSheet.getRow(4).getCell(15).value, "0");
  assert.equal(projSheet.getRow(4).getCell(16).value, "");

  // 2. handleGetExportVendorFinanceVendors forwards has_entries + group_by=project and reads back project worksheet
  const exportMock = makeMockRepository();
  const fullAdminDeps = {
    resolveSession: async () => makeSession(),
    repository: exportMock.repository,
  };
  const getProjExportRes = await handleGetExportVendorFinanceVendors(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/export?balance_filter=has_entries&group_by=project`),
    "true",
    fullAdminDeps,
  );
  assert.equal(getProjExportRes.status, 200);
  const exportCall = exportMock.calls.find(([name]) => name === "exportVendors");
  assert.ok(exportCall);
  assert.equal(exportCall[1].balance_filter, "has_entries");
  assert.equal(exportCall[1].group_by, "project");
  const routeProjWb = new ExcelJS.Workbook();
  await routeProjWb.xlsx.load(Buffer.from(new Uint8Array(await getProjExportRes.arrayBuffer())));
  assert.ok(routeProjWb.getWorksheet(VENDOR_FINANCE_EXPORT_PROJECTS_WORKSHEET_NAME));

  const getPartnerExportRes = await handleGetExportVendorFinanceVendors(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/export?balance_filter=has_entries&group_by=partner`),
    "true",
    fullAdminDeps,
  );
  assert.equal(getPartnerExportRes.status, 200);
  const routePartnerWb = new ExcelJS.Workbook();
  await routePartnerWb.xlsx.load(Buffer.from(new Uint8Array(await getPartnerExportRes.arrayBuffer())));
  assert.ok(routePartnerWb.getWorksheet(VENDOR_FINANCE_EXPORT_WORKSHEET_NAME));

  // 3. handlePostUpdatePartnerTaxType: Full Admin (Vendor + CTV), global finance accountant, denied personas, validation & replay
  const adminVatRes = await handlePostUpdatePartnerTaxType(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/tax-type`, {
      method: "POST",
      headers: { ...SAME_ORIGIN_POST_HEADERS, "Idempotency-Key": IDEM_1 },
      body: JSON.stringify({
        partner_kind: "VENDOR",
        tax_type: "VAT",
        reason: "Đối tác xuất hóa đơn GTGT",
      }),
    }),
    "VND_ALPHA",
    "true",
    fullAdminDeps,
  );
  assert.equal(adminVatRes.status, 200);
  const adminVatJson = await adminVatRes.json();
  assert.equal(adminVatJson.ok, true);
  assert.equal(adminVatJson.data.tax_type, "VAT");
  assert.equal(adminVatJson.data.partner_kind, "VENDOR");

  // Global finance accountant (vendor_finance_record @ ALL, non-catalog-admin) succeeds
  const globalAcctMock = makeMockRepository();
  const globalAcctDeps = {
    resolveSession: async () =>
      makeSession({ capabilities: ["vendor_finance_record"], scopes: [{ kind: "all" }] }),
    repository: globalAcctMock.repository,
  };
  const acctCtvTncnRes = await handlePostUpdatePartnerTaxType(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/CTV_001/tax-type`, {
      method: "POST",
      headers: { ...SAME_ORIGIN_POST_HEADERS, "Idempotency-Key": IDEM_2 },
      body: JSON.stringify({
        partner_kind: "COLLABORATOR",
        tax_type: "TNCN",
        reason: "CTV áp dụng khấu trừ TNCN",
      }),
    }),
    "CTV_001",
    "true",
    globalAcctDeps,
  );
  assert.equal(acctCtvTncnRes.status, 200);
  const acctCtvJson = await acctCtvTncnRes.json();
  assert.equal(acctCtvJson.data.partner_kind, "COLLABORATOR");
  assert.equal(acctCtvJson.data.tax_type, "TNCN");

  // Project-scoped accountant denied (403 VENDOR_FINANCE_ADMIN_DENIED)
  const scopedMock = makeMockRepository({
    actorAccess: {
      authorization_date: "2026-10-24",
      allowed: true,
      can_view: true,
      can_record: true,
      can_reconcile: true,
      can_manage_project_assignments: false,
      can_manage_partner_tax_type: false,
      visibility_scope: "PROJECT_SCOPED",
      record_scope: "ASSIGNED_PROJECTS",
      reconcile_scope: "ASSIGNED_PROJECTS",
      global_role_code: null,
      active_assigned_project_count: 1,
      authority_source: "accounting_department",
    },
  });
  const scopedDeniedRes = await handlePostUpdatePartnerTaxType(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/tax-type`, {
      method: "POST",
      headers: { ...SAME_ORIGIN_POST_HEADERS, "Idempotency-Key": IDEM_1 },
      body: JSON.stringify({ tax_type: "VAT" }),
    }),
    "VND_ALPHA",
    "true",
    {
      resolveSession: async () => makeSession({ capabilities: [], scopes: [] }),
      repository: scopedMock.repository,
    },
  );
  assert.equal(scopedDeniedRes.status, 403);
  assert.deepEqual(await scopedDeniedRes.json(), {
    ok: false,
    code: "VENDOR_FINANCE_ADMIN_DENIED",
  });

  // Viewer actor denied (403 VENDOR_FINANCE_RECORD_DENIED)
  const viewerMock = makeMockRepository({
    actorAccess: {
      authorization_date: "2026-10-24",
      allowed: true,
      can_view: true,
      can_record: false,
      can_reconcile: false,
      can_manage_project_assignments: false,
      can_manage_partner_tax_type: false,
      visibility_scope: "ALL",
      record_scope: "NONE",
      reconcile_scope: "NONE",
      global_role_code: "GLOBAL_VIEWER",
      active_assigned_project_count: 0,
      authority_source: "direct_grant_view",
    },
  });
  const viewerDeniedRes = await handlePostUpdatePartnerTaxType(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/tax-type`, {
      method: "POST",
      headers: { ...SAME_ORIGIN_POST_HEADERS, "Idempotency-Key": IDEM_1 },
      body: JSON.stringify({ tax_type: "VAT" }),
    }),
    "VND_ALPHA",
    "true",
    {
      resolveSession: async () => makeSession({ capabilities: [], scopes: [] }),
      repository: viewerMock.repository,
    },
  );
  assert.equal(viewerDeniedRes.status, 403);
  assert.deepEqual(await viewerDeniedRes.json(), {
    ok: false,
    code: "VENDOR_FINANCE_RECORD_DENIED",
  });

  // Invalid body & missing/invalid idempotency key -> 400
  const invalidTaxBodyRes = await handlePostUpdatePartnerTaxType(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/tax-type`, {
      method: "POST",
      headers: { ...SAME_ORIGIN_POST_HEADERS, "Idempotency-Key": IDEM_1 },
      body: JSON.stringify({ tax_type: "BAD_TAX" }),
    }),
    "VND_ALPHA",
    "true",
    fullAdminDeps,
  );
  assert.equal(invalidTaxBodyRes.status, 400);
  assert.deepEqual(await invalidTaxBodyRes.json(), {
    ok: false,
    code: "VENDOR_FINANCE_TAX_TYPE_INVALID",
  });

  const missingIdemRes = await handlePostUpdatePartnerTaxType(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/tax-type`, {
      method: "POST",
      headers: SAME_ORIGIN_POST_HEADERS,
      body: JSON.stringify({ tax_type: "VAT" }),
    }),
    "VND_ALPHA",
    "true",
    fullAdminDeps,
  );
  assert.equal(missingIdemRes.status, 400);
  assert.deepEqual(await missingIdemRes.json(), {
    ok: false,
    code: "IDEMPOTENCY_KEY_INVALID",
  });

  const badIdemRes = await handlePostUpdatePartnerTaxType(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/tax-type`, {
      method: "POST",
      headers: { ...SAME_ORIGIN_POST_HEADERS, "Idempotency-Key": "not-a-uuid" },
      body: JSON.stringify({ tax_type: "VAT" }),
    }),
    "VND_ALPHA",
    "true",
    fullAdminDeps,
  );
  assert.equal(badIdemRes.status, 400);
  assert.deepEqual(await badIdemRes.json(), {
    ok: false,
    code: "IDEMPOTENCY_KEY_INVALID",
  });

  // Replay returns 200 with replayed: true
  const replayRes = await handlePostUpdatePartnerTaxType(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/VND_ALPHA/tax-type`, {
      method: "POST",
      headers: { ...SAME_ORIGIN_POST_HEADERS, "Idempotency-Key": IDEM_3 },
      body: JSON.stringify({ tax_type: null }),
    }),
    "VND_ALPHA",
    "true",
    {
      resolveSession: async () => makeSession(),
      repository: {
        ...exportMock.repository,
        async updatePartnerTaxType(input) {
          return {
            ok: true,
            data: {
              authorization_date: "2026-10-24",
              partner_kind: input.partner_kind,
              partner_id: input.partner_id,
              vendor_id: input.partner_id,
              display_name: "Công ty TNHH Alpha",
              active: true,
              previous_tax_type: "VAT",
              tax_type: input.tax_type,
              changed: true,
              replayed: true,
            },
          };
        },
      },
    },
  );
  assert.equal(replayRes.status, 200);
  const replayJson = await replayRes.json();
  assert.equal(replayJson.data.replayed, true);
  assert.equal(replayJson.data.tax_type, null);
});

test("SEC-20 & SEC-21: vendor finance export neutralizes standalone tab/CR, preserves negative canonical minor strings, and caps monthly export rows at 10_000", async () => {
  const bytes = await buildVendorFinanceExportXlsx([
    {
      vendor_id: "\tVND_TAB_ONLY",
      display_name: "\rVendor CR Only",
      active: true,
      sub_ledger_count: 1,
      payable_total_minor: "-500000",
      shared_advance_balance_minor: "-9007199254740993",
      overdue_payable_minor: "0",
      overdue_entry_count: 0,
      last_effective_date: "2026-10-24",
      sub_ledgers: [],
      latest_reconciliation: null,
    },
  ]);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes));
  const sheet = wb.getWorksheet(VENDOR_FINANCE_EXPORT_WORKSHEET_NAME);
  assert.ok(sheet);
  const row2 = sheet.getRow(2);
  assert.equal(row2.getCell(3).value, "'\tVND_TAB_ONLY");
  // Leading \r is neutralized with ' (XML 1.0 normalizes bare \r to \n on XLSX reload)
  assert.equal(row2.getCell(4).value, "'\nVendor CR Only");
  assert.equal(row2.getCell(11).value, "-500000");
  assert.equal(row2.getCell(13).value, "-9007199254740993");

  // SEC-21: Monthly export must reject > 10_000 rows with 422 VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED
  let buildCalled = false;
  const mock = makeMockRepository();
  const oversizedRows = new Array(10_001).fill({});
  const oversizedRes = await handleGetExportVendorFinanceMonthlyReport(
    new Request(`${ORIGIN}/api/vendor-finance/reports/monthly/export?month=2026-11`),
    "true",
    {
      resolveSession: async () => makeSession(),
      repository: {
        ...mock.repository,
        async getMonthlyReport() {
          return {
            ok: true,
            data: {
              authorization_date: "2026-11-26",
              filters: { month: "2026-11", group_by: "project" },
              project_accountant_summaries: [],
              rows: oversizedRows,
              legacy_unallocated_rows: [],
              totals: {
                obligations_in_month_minor: "0",
                paid_in_month_minor: "0",
                advanced_in_month_minor: "0",
                advance_offset_in_month_minor: "0",
                paid_and_advanced_in_month_minor: "0",
                closing_payable_minor: "0",
                closing_advance_minor: "0",
              },
            },
          };
        },
      },
      async buildMonthlyReportExportXlsx() {
        buildCalled = true;
        return new Uint8Array();
      },
    },
  );
  assert.equal(oversizedRes.status, 422);
  assert.deepEqual(await oversizedRes.json(), {
    ok: false,
    code: "VENDOR_FINANCE_EXPORT_ROW_CAP_EXCEEDED",
  });
  assert.equal(buildCalled, false);
});

test("handleGetVendorFinanceVendors & handleGetExportVendorFinanceVendors forward period_mode/period_id/month/custom and include period columns in XLSX", async () => {
  const mock = makeMockRepository();
  const deps = {
    resolveSession: async () => makeSession(),
    repository: mock.repository,
  };

  const listCurRes = await handleGetVendorFinanceVendors(
    new Request(`${ORIGIN}/api/vendor-finance/vendors?period_mode=current`),
    "true",
    deps,
  );
  assert.equal(listCurRes.status, 200);
  const listCall = mock.calls.find(([name]) => name === "listVendors");
  assert.ok(listCall);
  assert.equal(listCall[1].period_mode, "current");

  const badMixedRes = await handleGetVendorFinanceVendors(
    new Request(`${ORIGIN}/api/vendor-finance/vendors?period_mode=current&month=2026-12`),
    "true",
    deps,
  );
  assert.equal(badMixedRes.status, 422);
  assert.deepEqual(await badMixedRes.json(), {
    ok: false,
    code: "VENDOR_FINANCE_DATE_INVALID",
  });

  const exportMonthRes = await handleGetExportVendorFinanceVendors(
    new Request(`${ORIGIN}/api/vendor-finance/vendors/export?month=2026-12&group_by=partner`),
    "true",
    deps,
  );
  assert.equal(exportMonthRes.status, 200);
  const expCall = mock.calls.find(([name]) => name === "exportVendors");
  assert.ok(expCall);
  assert.equal(expCall[1].period_mode, "month");
  assert.equal(expCall[1].month, "2026-12");

  const periodXlsxBytes = await buildVendorFinanceExportXlsx([
    {
      partner_kind: "VENDOR",
      partner_id: "VND-DHR",
      vendor_id: "VND-DHR",
      display_name: "VD DHR",
      tax_type: null,
      active: true,
      sub_ledger_count: 9,
      opening_balance_total_minor: "500000000",
      period_payable_total_minor: "3075036365",
      period_paid_total_minor: "500000000",
      payable_total_minor: "3075036365",
      advance_total_minor: "0",
      shared_advance_balance_minor: "0",
      overdue_payable_minor: "210843483",
      overdue_entry_count: 2,
      last_effective_date: "2026-12-14",
    },
  ]);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(periodXlsxBytes));
  const ws = wb.getWorksheet(VENDOR_FINANCE_EXPORT_WORKSHEET_NAME);
  assert.ok(ws);
  assert.equal(ws.getRow(2).getCell(8).value, "500000000");
  assert.equal(ws.getRow(2).getCell(9).value, "3075036365");
  assert.equal(ws.getRow(2).getCell(10).value, "500000000");
  assert.equal(ws.getRow(2).getCell(11).value, "3075036365");
});

test("Tax Ledger API handlers & XLSX includeTax / period_tax_summaries export", async () => {
  const mock = makeMockRepository();
  const deps = {
    resolveSession: async () => makeSession(),
    repository: mock.repository,
  };

  // 1. Update entry tax in open period (Owner Decision #4)
  const updTaxRes = await handlePostUpdateVendorFinanceEntryTax(
    new Request(`${ORIGIN}/api/vendor-finance/entries/${ENTRY_ID}/tax`, {
      method: "POST",
      headers: { ...SAME_ORIGIN_POST_HEADERS, "Idempotency-Key": IDEM_1 },
      body: JSON.stringify({
        apply_tax: true,
        tax_rate_bps: 800,
        settle_tax_immediately: false,
        reason: "Nhập thuế VAT 8% cho chứng từ kỳ mở",
        idempotency_key: IDEM_1,
      }),
    }),
    ENTRY_ID,
    "true",
    deps,
  );
  assert.equal(updTaxRes.status, 200);
  const updTaxJson = await updTaxRes.json();
  assert.equal(updTaxJson.ok, true);
  assert.equal(updTaxJson.data.entry.tax_amount_minor, "1200000");

  // 2. List tax ledger items
  const listTaxRes = await handleGetVendorFinanceTaxLedgerItems(
    new Request(`${ORIGIN}/api/vendor-finance/tax-settlements?tax_type=TNCN&settlement_status=UNPAID`),
    "true",
    deps,
  );
  assert.equal(listTaxRes.status, 200);
  const listTaxJson = await listTaxRes.json();
  assert.equal(listTaxJson.ok, true);
  assert.equal(listTaxJson.data.summary.unpaid_total_minor, "1700000");

  // 3. Batch settle tax entries
  const settleRes = await handlePostSettleVendorFinanceTaxEntries(
    new Request(`${ORIGIN}/api/vendor-finance/tax-settlements`, {
      method: "POST",
      headers: { ...SAME_ORIGIN_POST_HEADERS, "Idempotency-Key": IDEM_1 },
      body: JSON.stringify({
        tax_type: "VAT",
        entry_ids: [ENTRY_ID],
        paid_date: "2026-10-25",
        reason: "Đã thanh toán HĐ VAT cho Vendor Alpha",
        idempotency_key: IDEM_1,
      }),
    }),
    "true",
    deps,
  );
  assert.equal(settleRes.status, 201);
  const settleJson = await settleRes.json();
  assert.equal(settleJson.data.settlement.document_no, "VTAX-2026-000001");

  // 4. Reverse tax settlement
  const revTaxRes = await handlePostReverseVendorFinanceTaxSettlement(
    new Request(`${ORIGIN}/api/vendor-finance/tax-settlements/${BATCH_ID}/reverse`, {
      method: "POST",
      headers: { ...SAME_ORIGIN_POST_HEADERS, "Idempotency-Key": IDEM_1 },
      body: JSON.stringify({
        paid_date: "2026-10-26",
        reason: "Hoàn tác phiếu VAT do nhập nhầm ngày",
        idempotency_key: IDEM_1,
      }),
    }),
    BATCH_ID,
    "true",
    deps,
  );
  assert.equal(revTaxRes.status, 201);
  const revTaxJson = await revTaxRes.json();
  assert.equal(revTaxJson.data.reversal_settlement.settlement_kind, "REVERSAL");

  // 5. XLSX includeTax=true vs includeTax=false & Tồn đọng Nợ & Thuế theo Kỳ worksheet
  const vendorRowWithTax = [
    {
      partner_kind: "VENDOR",
      partner_id: "VND-TAX",
      vendor_id: "VND-TAX",
      display_name: "Vendor VAT 8%",
      tax_type: "VAT",
      default_tax_rate_bps: 800,
      active: true,
      sub_ledger_count: 1,
      opening_balance_total_minor: "0",
      period_payable_total_minor: "10000000",
      period_tax_total_minor: "800000",
      period_paid_total_minor: "0",
      payable_total_minor: "10000000",
      advance_total_minor: "0",
      shared_advance_balance_minor: "0",
      unpaid_tax_minor: "800000",
      unpaid_vat_tax_minor: "800000",
      unpaid_tncn_tax_minor: "0",
      overdue_payable_minor: "0",
      overdue_entry_count: 0,
      last_effective_date: "2026-12-18",
    },
  ];
  const wbWithTax = new ExcelJS.Workbook();
  await wbWithTax.xlsx.load(Buffer.from(await buildVendorFinanceExportXlsx(vendorRowWithTax, { includeTax: true })));
  const wsWith = wbWithTax.getWorksheet(VENDOR_FINANCE_EXPORT_WORKSHEET_NAME);
  const wbNoTax = new ExcelJS.Workbook();
  await wbNoTax.xlsx.load(Buffer.from(await buildVendorFinanceExportXlsx(vendorRowWithTax, { includeTax: false })));
  const wsNo = wbNoTax.getWorksheet(VENDOR_FINANCE_EXPORT_WORKSHEET_NAME);
  // Total cost column reflects 10,800,000 when includeTax=true and 10,000,000 when includeTax=false
  const totalCostColIdx = VENDOR_FINANCE_EXPORT_COLUMNS.findIndex((c) => c.key === "period_total_cost_minor") + 1;
  assert.ok(totalCostColIdx > 0);
  assert.equal(wsWith.getRow(2).getCell(totalCostColIdx).value, "10800000");
  assert.equal(wsNo.getRow(2).getCell(totalCostColIdx).value, "10000000");

  // Monthly report workbook includes Tồn đọng Nợ & Thuế theo Kỳ sheet
  const repBytes = await buildVendorFinanceMonthlyReportExportXlsx(
    {
      authorization_date: "2026-12-18",
      allowed_actions: {
        visibility_scope: "ALL",
        can_view: true,
        can_record: true,
        can_reconcile: true,
        can_manage_project_assignments: true,
        can_view_shared_advance: true,
        can_fund_vendor_advance: true,
        can_record_vendor_refund: true,
        can_apply_vendor_advance: true,
      },
      filters: { month: "2026-12", project_id: null, accountant_ref: null, vendor_id: null, contract_type: "all" },
      totals: {
        project_revenue_status: "MISSING_CANONICAL_SOURCE",
        project_revenue_minor: null,
        project_accountant_book_count: 0,
        sub_ledger_count: 0,
        obligations_in_month_minor: "10000000",
        tax_in_month_minor: "800000",
        paid_in_month_minor: "0",
        advanced_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "0",
        closing_payable_minor: "10000000",
        closing_advance_minor: "0",
        closing_unpaid_tax_minor: "800000",
        closing_unpaid_vat_minor: "800000",
        closing_unpaid_tncn_minor: "0",
      },
      period_tax_summaries: [
        {
          period_key: PERIOD_ID,
          period_id: PERIOD_ID,
          period_code: "P2026-12",
          period_label: "Kỳ 12/2026",
          start_date: "2026-12-01",
          end_date: "2026-12-31",
          base_obligations_minor: "10000000",
          remaining_payable_minor: "10000000",
          tax_incurred_minor: "800000",
          vat_tax_incurred_minor: "800000",
          tncn_tax_incurred_minor: "0",
          tax_paid_minor: "0",
          vat_tax_paid_minor: "0",
          tncn_tax_paid_minor: "0",
          unpaid_tax_minor: "800000",
          unpaid_vat_minor: "800000",
          unpaid_tncn_minor: "0",
          unpaid_tax_entry_count: 1,
        },
      ],
      project_accountant_summaries: [],
      rows: [],
      legacy_unallocated_rows: [],
    },
    { includeTax: true },
  );
  const repWb = new ExcelJS.Workbook();
  await repWb.xlsx.load(Buffer.from(repBytes));
  const periodTaxWs = repWb.getWorksheet(VENDOR_FINANCE_MONTHLY_PERIOD_TAX_SHEET_NAME);
  assert.ok(periodTaxWs);
  assert.equal(periodTaxWs.rowCount, 2);
});


