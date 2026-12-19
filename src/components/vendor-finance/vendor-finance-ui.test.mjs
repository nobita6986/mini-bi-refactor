import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (relUrl) => readFileSync(new URL(relUrl, import.meta.url), "utf8");

const pkgJson = JSON.parse(read("../../../package.json"));
const navRegistry = read("../../lib/navigation/registry.ts");
const desktopNav = read("../app-shell/desktop-nav.tsx");
const mobileNav = read("../app-shell/mobile-nav.tsx");
const appShell = read("../app-shell/app-shell.tsx");
const topNavShell = read("../app-shell/top-nav-shell.tsx");

const financeGate = read("../../app/finance/_lib/finance-page-gate.tsx");
const financeLayout = read("../../app/finance/layout.tsx");
const financeIndexPage = read("../../app/finance/page.tsx");
const financeVendorsPage = read("../../app/finance/vendors/page.tsx");
const financeOpeningPage = read("../../app/finance/opening-balance/page.tsx");
const financeVendorDetailPage = read("../../app/finance/vendors/[vendorId]/page.tsx");
const financeDocumentPage = read("../../app/finance/documents/[entryId]/page.tsx");
const financeReportsPage = read("../../app/finance/reports/page.tsx");
const financeProjectAssignmentsPage = read("../../app/finance/project-assignments/page.tsx");

const uiModel = read("../../lib/vendor-finance/ui-model.ts");
const listView = read("./vendor-finance-list-view.tsx");
const detailView = read("./vendor-finance-detail-view.tsx");
const periodsControls = read("./finance-accounting-periods-controls.tsx");
const entryDialogs = read("./vendor-finance-entry-dialogs.tsx");
const bulkImportDialog = read("./vendor-finance-bulk-import-dialog.tsx");
const evidenceDialogs = read("./vendor-finance-evidence-dialog.tsx");
const taxSettlementDialog = read("./vendor-finance-tax-settlement-dialog.tsx");
const documentView = read("./vendor-finance-document-view.tsx");
const monthlyReportView = read("./vendor-finance-monthly-report-view.tsx");
const governanceView = read("./vendor-finance-governance-view.tsx");
const partnerPortalView = read("../partner/vendor-finance-portal-view.tsx");
const publicWorkerNav = read("../worker-portal/public-worker-nav.tsx");
const documentCss = read("./vendor-finance-document.module.css");

test("Navigation & AppShell register Tài chính group with Công nợ đối tác (/finance/vendors), Báo cáo công nợ (/finance/reports), server capability predicate, feature gate, and print-hidden header", () => {
  assert.match(navRegistry, /\bfinance:\s*"Tài chính"/);
  assert.match(navRegistry, /id:\s*"finance"/);
  assert.match(navRegistry, /label:\s*"Công nợ đối tác"/);
  assert.match(navRegistry, /path:\s*"\/finance\/vendors"/);
  assert.match(navRegistry, /id:\s*"finance-reports"/);
  assert.match(navRegistry, /label:\s*"Báo cáo công nợ"/);
  assert.match(navRegistry, /path:\s*"\/finance\/reports"/);
  assert.match(navRegistry, /capability:\s*"vendor_finance"/);
  assert.match(navRegistry, /group:\s*"finance"/);
  assert.match(desktopNav, /"finance":\s*Landmark/);
  assert.match(desktopNav, /finance:\s*Receipt/);
  assert.match(mobileNav, /finance:\s*Receipt/);
  assert.match(
    appShell,
    /\(entry\.id !== "finance" && entry\.id !== "finance-reports"\) \|\|\s*vendorFinanceEnabled/,
  );
  assert.match(appShell, /process\.env\.DIRECT_ENTRY_API_ENABLED === "true"/);
  assert.match(topNavShell, /print:hidden/);
});

test("/finance/** routes enforce server-side renderVendorFinancePageGate with view vs record modes and Next.js 16 async params", () => {
  assert.match(financeLayout, /export const dynamic = "force-dynamic"/);
  assert.match(financeLayout, /resolveNavActorForAppShell\(/);
  assert.match(financeLayout, /<AppShell actor=\{actor\}>/);

  assert.match(financeGate, /import "server-only"/);
  assert.match(financeGate, /await connection\(\)/);
  assert.match(financeGate, /process\.env\.DIRECT_ENTRY_API_ENABLED/);
  assert.match(financeGate, /resolveActorForRequest\(\)/);
  assert.match(financeGate, /createVendorFinanceRepository\(\)\.getActorAccess\(/);
  assert.match(financeGate, /decideVendorFinancePageAccess\(/);
  assert.match(financeGate, /case "NOT_FOUND":\s*notFound\(\)/);
  assert.match(financeGate, /case "REDIRECT_LOGIN":/);
  assert.match(financeGate, /case "ACCOUNT_UNAVAILABLE":\s*return <AccountUnavailable \/>/);
  assert.match(financeGate, /case "TEMPORARY_UNAVAILABLE":\s*return <TemporaryUnavailable \/>/);
  assert.match(financeGate, /case "ACCESS_DENIED":\s*return <AccessDenied \/>/);

  for (const pageSrc of [
    financeIndexPage,
    financeVendorsPage,
    financeVendorDetailPage,
    financeDocumentPage,
    financeReportsPage,
    financeProjectAssignmentsPage,
  ]) {
    assert.match(pageSrc, /export const dynamic = "force-dynamic"/);
    assert.match(pageSrc, /renderVendorFinancePageGate\(/);
  }

  // Opening balance wizard route is permanently retired (404 via notFound)
  assert.match(financeOpeningPage, /notFound\(\)/);
  assert.doesNotMatch(financeOpeningPage, /OpeningBalanceWizard/);
  // Project assignments & global roles governance route is strictly gated by `requiredMode: "admin"`
  assert.match(financeProjectAssignmentsPage, /requiredMode:\s*"admin"/);
  for (const viewPageSrc of [
    financeIndexPage,
    financeVendorsPage,
    financeVendorDetailPage,
    financeDocumentPage,
    financeReportsPage,
  ]) {
    assert.match(viewPageSrc, /requiredMode:\s*"view"/);
  }

  // Next.js 16 async params validation
  assert.match(financeVendorDetailPage, /params:\s*Promise<\{\s*vendorId:\s*string\s*\}>/);
  assert.match(financeVendorDetailPage, /await params/);
  assert.match(financeVendorDetailPage, /isCanonicalUiVendorId\(/);
  assert.match(financeDocumentPage, /params:\s*Promise<\{\s*entryId:\s*string\s*\}>/);
  assert.match(financeDocumentPage, /await params/);
  assert.match(financeDocumentPage, /isUuidString\(/);
});

test("Vendor List & Detail views implement KPIs, debounced search, pagination, view-only gating, and non-optimistic server refreshes", () => {
  // Vendor list view
  assert.match(listView, /PageShell/);
  assert.match(listView, /PageHeader/);
  assert.match(listView, /FilterToolbar/);
  assert.match(listView, /DataTableContainer/);
  assert.match(listView, /DATA_TABLE_CLASS/);
  assert.match(listView, /OffsetPager/);
  assert.match(listView, /StatusBadge/);
  assert.match(listView, /vfin-kpi-payable/);
  assert.match(listView, /vfin-kpi-advance/);
  assert.match(listView, /vfin-kpi-nonzero-count/);
  assert.match(listView, /vfin-kpi-net/);
  assert.match(listView, /vfin-view-only-badge/);
  assert.doesNotMatch(listView, /\/finance\/opening-balance|Khởi tạo công nợ đầu kỳ/);
  assert.doesNotMatch(listView, /method:\s*"(PUT|PATCH|DELETE)"/);
  assert.match(listView, /buildUpdatePartnerTaxTypeUrl\(/);
  assert.match(listView, /buildUpdatePartnerTaxTypeRequest\(/);
  assert.match(listView, /parseUpdatePartnerTaxTypeEnvelope\(/);

  // Vendor detail view: KPIs, accessible tablist, CursorLoadMore ledger, OffsetPager reconciliations, role-gated write CTAs
  assert.match(detailView, /CursorLoadMore/);
  assert.match(detailView, /OffsetPager/);
  assert.match(detailView, /role="tablist"/);
  assert.match(detailView, /role="tab"/);
  assert.match(detailView, /role="tabpanel"/);
  assert.match(detailView, /ArrowRight/);
  assert.match(detailView, /ArrowLeft/);
  assert.match(detailView, /data-ui-panel-motion="true"/);
  assert.match(detailView, /vendor\.totals\.debt_recorded_minor/);
  assert.match(detailView, /vendor\.totals\.payroll_recorded_minor/);
  assert.match(detailView, /vendor\.totals\.payment_recorded_minor/);
  assert.match(detailView, /vendor\.totals\.advance_recorded_minor/);
  assert.match(detailView, /canRecord && entry\.can_reverse/);
  assert.match(detailView, /canRecord && entry\.can_attach_evidence/);
  assert.match(detailView, /canReconcile && rec\.can_attach_evidence/);
  assert.match(detailView, /vendor && canReconcile/);
  assert.match(detailView, /vendor && canRecord && allowedEntryTypes\.length > 0/);
  assert.match(detailView, /vfin-subledger-switcher/);
});

test("VFIN-02: Monthly project debt report & Full Admin governance views enforce non-netted sub-ledgers, clean 5-card KPIs (opening & in-month opening) without unbacked revenue, monthly Excel export, and OCC/idempotent admin dialogs", () => {
  assert.doesNotMatch(monthlyReportView, /PROJECT_REVENUE_MISSING_SOURCE_LABEL_VI/);
  assert.doesNotMatch(monthlyReportView, /PROJECT_REVENUE_MISSING_SOURCE_NOTE_VI/);
  assert.doesNotMatch(monthlyReportView, /vfin-project-revenue-missing-note/);
  assert.doesNotMatch(monthlyReportView, /vfin-kpi-revenue-missing/);
  assert.doesNotMatch(monthlyReportView, /Doanh thu dự án/);
  assert.doesNotMatch(monthlyReportView, /exceljs/);
  assert.match(monthlyReportView, /summarizeMonthlyReportOpeningTotals\(/);
  assert.match(monthlyReportView, /Phải trả đầu kỳ/);
  assert.match(monthlyReportView, /Đã tính mở sổ trong tháng/);
  assert.match(monthlyReportView, /Trong đó mở sổ trong tháng:/);
  assert.match(monthlyReportView, /Còn nợ cuối kỳ/);
  assert.match(monthlyReportView, /Số dư cuối tháng/);
  assert.match(monthlyReportView, /xl:grid-rows-\[auto_auto_1fr\]/);
  assert.match(monthlyReportView, /xl:row-span-3 xl:grid-rows-subgrid/);
  assert.match(monthlyReportView, /vfin-monthly-kpi-opening-payable/);
  assert.match(monthlyReportView, /vfin-monthly-kpi-opening-advance/);
  assert.match(monthlyReportView, /vfin-monthly-kpi-opening-in-month/);
  assert.match(monthlyReportView, /vfin-monthly-kpi-obligations/);
  assert.match(monthlyReportView, /vfin-monthly-kpi-paid-advanced/);
  assert.match(monthlyReportView, /vfin-monthly-kpi-closing-payable/);
  assert.match(monthlyReportView, /vfin-monthly-kpi-closing-advance/);
  const kpiSection = monthlyReportView.split('data-testid="vfin-monthly-kpis"')[1]?.split("</section>")[0] ?? "";
  assert.ok(kpiSection);
  assert.doesNotMatch(kpiSection, /Còn nợ:/);
  assert.doesNotMatch(kpiSection, /·/);
  assert.doesNotMatch(kpiSection, /whitespace-nowrap/);
  assert.match(monthlyReportView, /vfin-monthly-row-opening-in-month/);
  assert.match(monthlyReportView, /parseMonthlyReportEnvelope\(/);
  assert.match(monthlyReportView, /buildMonthlyReportUrl\(/);
  assert.match(monthlyReportView, /buildMonthlyReportExportUrl\(/);
  assert.match(monthlyReportView, /isUsableVendorFinanceExportBlob\(/);
  assert.match(monthlyReportView, /resolveVendorFinanceMonthlyReportExportFilename\(/);
  assert.match(monthlyReportView, /vfin-monthly-export-excel-btn/);
  assert.match(monthlyReportView, /buildVendorEntriesUrl\(/);
  assert.match(monthlyReportView, /CursorLoadMore/);
  assert.doesNotMatch(monthlyReportView, /method:\s*"(POST|PUT|PATCH|DELETE)"/);

  assert.match(governanceView, /vfin-governance-panel-assignments/);
  assert.match(governanceView, /Vendor \/ CTV đã phát sinh giao dịch/);
  assert.match(governanceView, /transacted_vendor_count/);
  assert.match(governanceView, /buildAssignProjectAccountantRequest\(/);
  assert.match(governanceView, /buildEndProjectAccountantRequest\(/);
  assert.match(governanceView, /href="\/admin\/access\/groups"/);
  assert.doesNotMatch(
    governanceView,
    /vfin-governance-panel-global-roles|buildAssignGlobalRoleRequest\(|buildEndGlobalRoleRequest\(/,
  );
  assert.doesNotMatch(governanceView, /vfin-governance-panel-vendors|buildSetProjectVendorLinkRequest|Liên kết Dự án – Vendor/);
  assert.doesNotMatch(governanceView, /type="checkbox"/);
});

test("VFIN-03: Contract-type sub-ledgers (Thời vụ / Chính thức / Chưa phân loại), reference total disclosure, and explicit legacy classification dialog", () => {
  assert.match(listView, /vfin-contract-type-filter/);
  assert.match(listView, /tổng tham khảo/i);
  assert.match(listView, /CONTRACT_TYPE_LABELS_VI\[sub\.contract_type\]/);

  assert.match(detailView, /vfin-reference-total-disclosure/);
  assert.match(detailView, /vfin-open-classify-subledger-btn/);
  assert.match(detailView, /vfin-subledger-classification-audit/);
  assert.match(detailView, /ClassifyVendorSubLedgerDialog/);
  assert.match(detailView, /CONTRACT_TYPE_LABELS_VI\[sub\.contract_type\]/);

  assert.match(entryDialogs, /export function ClassifyVendorSubLedgerDialog/);
  assert.match(entryDialogs, /vfin-classify-subledger-dialog/);
  assert.match(entryDialogs, /buildClassifySubLedgerRequest\(/);
  assert.match(entryDialogs, /parseClassifySubLedgerEnvelope\(/);
  assert.match(entryDialogs, /vfin-record-contract-type-select/);
  assert.match(entryDialogs, /vfin-reconciliation-subledger-select/);
  assert.match(entryDialogs, /không cho phép đổi loại hợp đồng khi hoàn tác/);

  assert.match(documentView, /CONTRACT_TYPE_LABELS_VI\[entry\.contract_type\]/);

  assert.match(monthlyReportView, /vfin-monthly-contract-type-filter/);
  assert.match(monthlyReportView, /Loại hợp đồng/);
  assert.doesNotMatch(monthlyReportView, /Lọc theo Loại hợp đồng \(Sổ riêng\)/);
  assert.match(monthlyReportView, /tổng tham khảo/i);
  assert.match(monthlyReportView, /CONTRACT_TYPE_LABELS_VI\[sum\.contract_type\]/);
  assert.match(monthlyReportView, /CONTRACT_TYPE_LABELS_VI\[row\.contract_type\]/);
});

test("Entry, Reversal, Reconciliation, Evidence, and Opening Balance Wizard honor two-phase evidence commit, non-auto-adjustment, and atomic batch rules", () => {
  // Record entry & Reconciliation dialogs lock into post-commit evidence recovery if image upload fails
  assert.match(entryDialogs, /vfin-record-entry-evidence-recovery/);
  assert.match(entryDialogs, /vfin-reconciliation-evidence-recovery/);
  assert.match(entryDialogs, /uploadEvidenceForCommittedTarget\(/);
  assert.match(evidenceDialogs, /uploadEvidenceForCommittedTarget\(/);
  assert.match(evidenceDialogs, /parseEvidenceDownloadEnvelope\(/);

  // Reconciliation explicitly states it never auto-creates an adjustment and never calls /entries
  assert.match(entryDialogs, /Không tự động sinh điều chỉnh \(adjustment\)/);
  const [, recDialogSection] = entryDialogs.split("export function CreateVendorReconciliationDialog");
  assert.ok(recDialogSection);
  assert.doesNotMatch(recDialogSection, /buildVendorEntriesUrl|buildRecordEntryRequest/);

  // Opening balance uses Adjustment Increase / Decrease helper note, transaction date label, explicit period selector, due_date & ref doc inputs
  assert.match(entryDialogs, /vfin-adjustment-opening-note/);
  assert.match(entryDialogs, /Điều chỉnh tăng \/ Điều chỉnh giảm/);
  assert.match(entryDialogs, /vfin-record-due-date-input/);
  assert.match(entryDialogs, /vfin-record-period-select/);
  assert.match(bulkImportDialog, /vfin-bulk-default-period-select/);
  assert.match(entryDialogs, /useState<string>\(""\)/);
  assert.match(entryDialogs, /reference_document_no:\s*referenceDocumentNo/);
  assert.match(entryDialogs, /Ngày thực hiện giao dịch/);
  for (const [label, src] of [
    ["entryDialogs", entryDialogs],
    ["bulkImportDialog", bulkImportDialog],
    ["taxSettlementDialog", taxSettlementDialog],
    ["detailView", detailView],
    ["documentView", documentView],
    ["monthlyReportView", monthlyReportView],
    ["periodsControls", periodsControls],
    ["partnerPortalView", partnerPortalView],
  ]) {
    assert.doesNotMatch(src, /Ngày hiệu lực|Ngày hạch toán/, `${label} must use Ngày thực hiện giao dịch`);
  }
});

test("Semantic printable voucher uses HTML + @media print CSS, server snapshot fields, mandatory non-bank-proof disclaimer, and zero PDF libraries", () => {
  assert.match(documentView, /<article/);
  assert.match(documentView, /window\.print\(\)/);
  assert.match(documentView, /\/brand\/hrpartner-logo\.png/);
  assert.match(documentView, /entry\.vendor_display_name_snapshot/);
  assert.match(documentView, /entry\.document_no/);
  assert.match(documentView, /entry\.document_title_vi/);
  assert.match(documentView, /vfin-voucher-disclaimer/);
  assert.match(documentView, /VFIN_UI_INTERNAL_DISCLAIMER_VI/);

  assert.match(documentCss, /@page\s*\{\s*size:\s*A4 portrait;\s*margin:\s*12mm;\s*\}/);
  assert.match(documentCss, /@media print/);
  assert.match(documentCss, /\.screenOnly\s*\{\s*display:\s*none !important;\s*\}/);

  const allDeps = {
    ...(pkgJson.dependencies ?? {}),
    ...(pkgJson.devDependencies ?? {}),
  };
  for (const forbiddenPdfPkg of [
    "jspdf",
    "pdfmake",
    "html2pdf.js",
    "@react-pdf/renderer",
    "puppeteer-pdf",
    "react-to-print",
  ]) {
    assert.equal(
      forbiddenPdfPkg in allDeps,
      false,
      `Forbidden PDF/print library ${forbiddenPdfPkg} must not be added`,
    );
  }
});

test("Client Vendor Finance modules contain zero browser Supabase calls, zero permission editors, zero floating-point money math, and zero node/server-only runtime imports", () => {
  const clientFiles = [
    ["ui-model.ts", uiModel],
    ["vendor-finance-list-view.tsx", listView],
    ["vendor-finance-detail-view.tsx", detailView],
    ["finance-accounting-periods-controls.tsx", periodsControls],
    ["vendor-finance-entry-dialogs.tsx", entryDialogs],
    ["vendor-finance-tax-settlement-dialog.tsx", taxSettlementDialog],
    ["vendor-finance-evidence-dialog.tsx", evidenceDialogs],
    ["vendor-finance-document-view.tsx", documentView],
    ["vendor-finance-monthly-report-view.tsx", monthlyReportView],
    ["vendor-finance-governance-view.tsx", governanceView],
    ["vendor-finance-portal-view.tsx", partnerPortalView],
  ];

  for (const [name, src] of clientFiles) {
    assert.doesNotMatch(src, /from\s+["']node:/, `${name} must not import node:*`);
    assert.doesNotMatch(src, /["']server-only["']/, `${name} must not import server-only`);
    assert.doesNotMatch(
      src,
      /@supabase\/|supabase\.from\(|rest\/v1|service_role/i,
      `${name} must not access Supabase/PostgREST from browser`,
    );
    assert.doesNotMatch(
      src,
      /import\s+(?!type\b)[^;]*vendor-finance-contract/,
      `${name} must only use import type from vendor-finance-contract`,
    );
    assert.doesNotMatch(
      src,
      /parseFloat\s*\(|Number\.parseFloat\s*\(/,
      `${name} must not use parseFloat for monetary values`,
    );
    assert.doesNotMatch(
      src,
      /ma trận quyền|permission.?matrix|capability.?editor/i,
      `${name} must not introduce permission editor or matrix`,
    );
    assert.equal(
      src.includes("text-primary-foreground"),
      false,
      `${name} must not use broken token text-primary-foreground`,
    );
  }
});

test("VFIN-04: Vendor shared advance balance, 4 shared advance dialogs, cross-project redaction copy, monthly report offset column, and Excel (.xlsx) export", () => {
  // Target 1: Vendor list view shared advance KPI + column + Excel export button
  assert.match(listView, /vfin-kpi-shared-advance/);
  assert.match(listView, /vfin-vendor-shared-advance/);
  assert.match(listView, /canViewSharedAdvance/);
  assert.match(listView, /vfin-export-excel-btn/);
  assert.match(listView, /buildVendorExportUrl\(/);
  assert.match(listView, /isUsableVendorFinanceExportBlob\(/);
  assert.match(listView, /resolveVendorFinanceExportFilename\(/);
  assert.match(listView, /URL\.revokeObjectURL\(/);

  // Target 2: Vendor detail view shared advance card, 3rd tab, cross-project redaction copy, no evidence upload on shared advances, no legacy + Tạm ứng button
  assert.match(detailView, /vfin-detail-shared-advance-card/);
  assert.match(detailView, /vfin-detail-shared-advance-balance/);
  assert.match(detailView, /vfin-open-fund-advance-btn/);
  assert.match(detailView, /vfin-open-vendor-refund-btn/);
  assert.match(detailView, /vfin-open-apply-offset-btn/);
  assert.match(detailView, /vfin-tab-shared-advances/);
  assert.match(detailView, /vfin-shared-advances-table/);
  assert.match(detailView, /VFIN_UI_REDACTED_FIELD_LABEL_VI/);
  assert.match(detailView, /vfin-reverse-shared-movement-btn/);
  assert.doesNotMatch(detailView, /\+ Tạm ứng/);

  // Shared-advance effect & stale load-more regression guards
  assert.match(
    detailView,
    /detail !== null &&\s*detail\.vendor\.vendor_id === vendorId &&\s*detail\.allowed_actions\.can_view_shared_advance === true/,
  );
  assert.match(
    detailView,
    /\[vendorId,\s*partnerKind,\s*canViewSharedAdvance,\s*movementTypeFilter,\s*refreshNonce\]/,
  );
  assert.match(
    detailView,
    /resolvedActiveTab:\s*DetailTab\s*=\s*activeTab === "shared_advances" && !canViewSharedAdvance \? "ledger" : activeTab/,
  );
  assert.match(detailView, /sharedMovementsRequestGenRef/);
  assert.match(detailView, /sharedLoadMoreAbortRef/);
  assert.match(detailView, /shouldCommitSharedAdvanceLoadMore\(/);
  assert.match(detailView, /mergeUniqueSharedAdvanceMovements\(/);

  // Target 3: Shared advance mutation dialogs + balance-race reload + no ADVANCE_RECORDED / OPENING_ADVANCE creation paths
  assert.match(entryDialogs, /export function FundVendorSharedAdvanceDialog/);
  assert.match(entryDialogs, /vfin-fund-shared-advance-dialog/);
  assert.match(entryDialogs, /export function RecordVendorRefundDialog/);
  assert.match(entryDialogs, /vfin-record-vendor-refund-dialog/);
  assert.doesNotMatch(entryDialogs, /ApplyVendorSharedAdvanceOffsetDialog/);
  assert.doesNotMatch(entryDialogs, /vfin-apply-shared-advance-offset-dialog/);
  assert.doesNotMatch(detailView, /ApplyVendorSharedAdvanceOffsetDialog/);
  assert.match(entryDialogs, /export function ReverseVendorSharedAdvanceMovementDialog/);
  assert.match(entryDialogs, /vfin-reverse-shared-advance-dialog/);
  assert.match(entryDialogs, /VENDOR_FINANCE_INSUFFICIENT_SHARED_ADVANCE/);
  assert.match(entryDialogs, /VENDOR_FINANCE_INSUFFICIENT_SUBLEDGER_PAYABLE/);
  assert.match(entryDialogs, /t !== "ADVANCE_RECORDED"/);

  // Target 4: Monthly report separate advance_offset_in_month_minor KPI, summary column, and detail column
  assert.match(monthlyReportView, /vfin-monthly-kpi-advance-offset/);
  assert.match(monthlyReportView, /vfin-monthly-summary-advance-offset/);
  assert.match(monthlyReportView, /vfin-monthly-row-advance-offset/);
  assert.match(monthlyReportView, /totals\.advance_offset_in_month_minor/);
  assert.match(monthlyReportView, /sum\.advance_offset_in_month_minor/);
  assert.match(monthlyReportView, /row\.advance_offset_in_month_minor/);

  // Target 5 (VFIN-05): Unified Payment + Advance Offset form in RecordVendorEntryDialog + lost-response retry lock + active accountant sub-ledger resolution
  assert.match(entryDialogs, /vfin-record-payment-amount-input/);
  assert.match(entryDialogs, /vfin-record-offset-amount-input/);
  assert.match(entryDialogs, /vfin-record-settlement-summary/);
  assert.match(entryDialogs, /buildRecordPaymentWithOffsetRequest\(/);
  assert.match(entryDialogs, /buildRecordVendorPaymentWithOffsetUrl\(/);
  assert.match(entryDialogs, /parseRecordPaymentWithOffsetEnvelope\(/);
  assert.match(entryDialogs, /resolveActiveProjectSubLedgerForRecord\(/);
  assert.match(entryDialogs, /applyRecordEntryDialogDraftEdit\(/);
  assert.match(entryDialogs, /applyRecordEntryMutationOutcome\(/);
  assert.match(entryDialogs, /canDismissRecordEntryDialog\(/);
  assert.match(entryDialogs, /attemptCloseRecordEntryDialog\(/);
  assert.match(entryDialogs, /reloadLedgerForAmbiguousRetryVerification\(/);
  assert.match(entryDialogs, /unlockRecordEntryDialogAfterLedgerReconciliation\(/);
  assert.match(
    entryDialogs,
    /closeDisabled=\{submitting \|\| retryingEvidence \|\| reloadingLedger \|\| ambiguousRetryLocked\}/,
  );
  assert.match(entryDialogs, /vfin-record-ambiguous-retry-lock/);
  assert.match(entryDialogs, /vfin-record-reload-ledger-btn/);
  assert.match(entryDialogs, /vfin-record-reloaded-ledger-preview/);
  assert.match(entryDialogs, /vfin-record-unlock-after-reconcile-btn/);
  assert.match(detailView, /openUnifiedOffsetDialog/);
});

test("Compact Vendor Finance UI: streamlined PageHeaders, aligned filter grids with bold foreground labels, updated table headers/data-labels, and single-line currency formatting", () => {
  // 1. Vendor list view
  assert.match(listView, /<PageHeader\s+title="Công nợ & Tạm ứng Vendor \/ CTV"\s+actions=\{/);
  assert.doesNotMatch(listView, /eyebrow="Tài chính Vendor theo Dự án & Kế toán phụ trách"/);
  assert.match(listView, /Không bù trừ chéo sổ/);
  assert.match(listView, /grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12 items-end/);
  assert.match(listView, /font-semibold text-foreground/);
  assert.match(listView, /<th scope="col"[^>]*>\s*Sổ theo DA x KT x HĐ\s*<\/th>/);
  assert.doesNotMatch(listView, /Sổ theo Dự án × Kế toán phụ trách × Loại HĐ \(Không bù trừ\)/);
  assert.match(listView, /data-label="Sổ theo DA x KT x HĐ"/);
  assert.match(listView, /<th\s+scope="col"\s+data-testid="vfin-th-shared-advance"[^>]*>\s*Dư ứng\s*<\/th>/);
  assert.match(listView, /data-label="Dư ứng"/);
  assert.match(listView, /<th scope="col"[^>]*>\s*Công nợ\s*<\/th>/);
  assert.match(listView, /data-label="Công nợ"/);
  assert.doesNotMatch(listView, /<th scope="col"[^>]*>\s*Bút toán\s*<\/th>/);
  assert.doesNotMatch(listView, /data-label="Bút toán"/);
  assert.doesNotMatch(listView, /<th scope="col"[^>]*>\s*GD gần nhất\s*<\/th>/);
  assert.doesNotMatch(listView, /data-label="GD gần nhất"/);
  assert.doesNotMatch(listView, /GD gần nhất:/);
  assert.match(listView, /vfin-th-total-cost/);
  assert.match(listView, /vfin-include-tax-checkbox/);
  assert.match(listView, /vfin-vendor-total-cost/);
  assert.match(listView, /vfin-open-tax-settlement-btn/);
  assert.match(listView, /vfin-edit-tax-rate-input/);
  assert.match(detailView, /EditEntryTaxDialog/);
  assert.match(detailView, /vfin-edit-entry-tax-btn/);
  assert.match(detailView, /vfin-settle-entry-tax-btn/);
  assert.match(detailView, /vfin-detail-open-tax-settlement-btn/);
  assert.match(documentView, /vfin-voucher-tax-amount/);
  assert.match(documentView, /vfin-voucher-total-cost/);
  assert.match(monthlyReportView, /vfin-monthly-tax-kpis/);
  assert.match(monthlyReportView, /vfin-report-include-tax-checkbox/);
  assert.match(monthlyReportView, /vfin-monthly-period-tax-table/);
  assert.match(monthlyReportView, /vfin-monthly-tax-status-filter/);
  assert.match(monthlyReportView, /vfin-report-open-tax-settlement-btn/);
  assert.match(taxSettlementDialog, /vfin-tax-settlement-dialog/);
  assert.match(listView, /whitespace-nowrap/);
  assert.match(listView, /LIST_TD_CLASS\s*=\s*`\$\{DATA_TABLE_TD_CLASS\}[^`]*align-middle`/);
  assert.doesNotMatch(listView, /align-top/);

  // 2. Monthly report view
  assert.match(monthlyReportView, /<PageHeader\s+title="Báo cáo công nợ Vendor \/ CTV theo Kỳ & Dự án"\s+actions=\{/);
  assert.doesNotMatch(monthlyReportView, /eyebrow="Báo cáo quản trị tài chính dự án"/);
  assert.match(monthlyReportView, /formatAggregatedVndMinor\(/);
  assert.match(monthlyReportView, /grid-cols-1 items-stretch gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5/);
  assert.doesNotMatch(monthlyReportView, /grid-cols-1 items-stretch gap-3 sm:grid-cols-2 xl:grid-cols-4/);
  assert.match(monthlyReportView, /whitespace-normal break-words/);
  assert.match(monthlyReportView, /whitespace-nowrap/);
  assert.match(monthlyReportView, /REPORT_TD_CLASS\s*=\s*`\$\{DATA_TABLE_TD_CLASS\}[^`]*align-middle`/);
  assert.doesNotMatch(monthlyReportView, /align-top/);

  // 3. Vendor / CTV detail view
  assert.match(detailView, /<PageHeader\s+title=\{vendor \? vendor\.display_name : `Chi tiết công nợ \$\{partnerKindLabel\}`\}\s+badge=\{/);
  assert.doesNotMatch(detailView, /eyebrow=\{`Mã Vendor: \$\{vendorId\}`\}/);
  assert.match(detailView, /Mã \{partnerKindLabel\}: \{vendorId\}/);
  assert.match(detailView, /whitespace-nowrap/);
});

test("Finance v2 UI: CTV Sổ công nợ parity, global periods manager, tax type filters/badges, due dates & overdue warnings, and Project <-> Partner toggles", () => {
  // Navigation & Partner Portal CTV parity
  assert.match(navRegistry, /id:\s*"partner-finance"[\s\S]*capability:\s*"partner_portal"/);
  assert.match(publicWorkerNav, /COLLABORATOR/);
  assert.match(publicWorkerNav, /\/partner\/finance/);
  assert.match(partnerPortalView, /partner-finance-kind-badge/);
  assert.match(partnerPortalView, /partner-finance-tax-badge/);
  assert.match(partnerPortalView, /partner-finance-overview-overdue-banner/);
  assert.match(partnerPortalView, /partner-finance-tx-due-status-filter/);
  assert.match(partnerPortalView, /resolvedPartnerKind !== "COLLABORATOR"/);
  assert.match(partnerPortalView, /FinancePeriodFilterControls/);
  assert.match(partnerPortalView, /formatDueStatusPresentation\(/);

  // List & Report v2 controls
  assert.match(listView, /vfin-group-by-toggle/);
  assert.match(listView, /vfin-non-project-summary/);
  assert.match(listView, /vfin-partner-kind-filter/);
  assert.match(listView, /vfin-tax-type-filter/);
  assert.match(listView, /vfin-overdue-warning/);
  assert.match(listView, /vfin-open-period-manager-btn/);
  assert.match(listView, /FinanceAccountingPeriodManagerDialog/);

  assert.match(monthlyReportView, /vfin-report-group-by-toggle/);
  assert.match(monthlyReportView, /vfin-report-non-project-summary/);
  assert.match(monthlyReportView, /vfin-monthly-partner-kind-filter/);
  assert.match(monthlyReportView, /vfin-monthly-tax-type-filter/);
  assert.match(monthlyReportView, /vfin-report-manage-periods-btn/);
  assert.match(monthlyReportView, /vfin-monthly-overdue-banner/);
  assert.match(monthlyReportView, /FinanceAccountingPeriodManagerDialog/);

  assert.match(detailView, /vfin-detail-partner-kind-badge/);
  assert.match(detailView, /vfin-detail-tax-type-badge/);
  assert.match(detailView, /vfin-detail-due-status-filter/);
  assert.match(detailView, /vfin-detail-overdue-banner/);
  assert.match(detailView, /FinancePeriodFilterControls/);
  assert.match(detailView, /formatDueStatusPresentation\(/);

  assert.match(documentView, /entry\.due_date/);
  assert.match(documentView, /entry\.reference_document_no/);
  assert.match(documentView, /formatTaxTypeLabelVi\(/);

  assert.match(periodsControls, /export function FinancePeriodFilterControls/);
  assert.match(periodsControls, /export function FinanceAccountingPeriodManagerDialog/);
  assert.match(periodsControls, /vfin-period-manager-dialog/);
  assert.doesNotMatch(periodsControls, /vfin-period-create-code/);
  assert.match(periodsControls, /vfin-period-edit-form/);
  assert.match(periodsControls, /vfin-period-delete-confirm-form/);
  assert.match(periodsControls, /buildUpdateAccountingPeriodUrl\(/);
  assert.match(periodsControls, /buildDeleteAccountingPeriodUrl\(/);
  assert.doesNotMatch(periodsControls, /\$\{p\.period_code\}:/);

  assert.match(entryDialogs, /<CatalogFilterCombobox[\s\S]*?dataTestId="vfin-record-project-select"/);
  assert.doesNotMatch(entryDialogs, /\$\{p\.period_code\}:/);
  assert.match(bulkImportDialog, /<CatalogFilterCombobox[\s\S]*?dataTestId="vfin-bulk-default-project-select"/);
  assert.doesNotMatch(bulkImportDialog, /\$\{p\.period_code\}:/);
});

test("Finance v2 UAT R2: 2-row filter grid, Trạng thái đối tác, dedicated Loại thuế column & Chỉnh loại thuế dialog, inline Theo tháng period controls, and Công nợ đối tác nav label", () => {
  // List view 2-row 12-col filter layout + toggle inside FilterToolbar.summary + Trạng thái đối tác
  assert.match(listView, /lg:col-span-4/);
  assert.match(listView, /lg:col-span-2/);
  assert.match(listView, /lg:col-span-3/);
  assert.match(listView, /Trạng thái đối tác/);
  assert.doesNotMatch(listView, /Trạng thái Vendor/);
  const listToolbarBlock = listView.split('dataTestId="vfin-vendor-filter-toolbar"')[1]?.split("<div className=\"grid grid-cols-1")[0] ?? "";
  assert.ok(listToolbarBlock);
  assert.match(listToolbarBlock, /vfin-group-by-toggle/);
  assert.doesNotMatch(listToolbarBlock, /\bactions=\{/);

  // Dedicated Loại thuế column + Chỉnh loại thuế dialog
  assert.match(listView, /<th scope="col"[^>]*>\s*Loại thuế\s*<\/th>/);
  assert.match(listView, /canManagePartnerTaxType/);
  assert.match(listView, /vfin-edit-tax-type-btn/);
  assert.match(listView, /vfin-edit-tax-type-dialog/);
  assert.match(listView, /Chỉnh loại thuế/);

  // Compact month period filter & live VN date fallback
  assert.match(periodsControls, /<option value="month">Theo tháng<\/option>/);
  assert.match(periodsControls, /Tháng đối chiếu/);
  assert.match(periodsControls, /Tháng hiện tại/);
  assert.match(periodsControls, /sm:flex-row sm:flex-wrap sm:items-end/);
  assert.match(
    periodsControls,
    /<div className="flex min-h-10 w-full items-center sm:w-auto">\s*<Button[\s\S]*?data-testid="vfin-period-current-month-btn"[\s\S]*?className="w-full sm:w-auto shrink-0"/,
  );
  assert.match(periodsControls, /Asia\/Ho_Chi_Minh/);
  assert.doesNotMatch(periodsControls, /"2026-01-01"/);

  // Detail view compact filter row + todayIso fallback
  assert.match(detailView, /flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end/);
  assert.match(detailView, /todayIso=\{detail\?\.authorization_date \?\? contextData\?\.authorization_date \?\? ""\}/);

  // BI menu label renamed without touching Partner portal "Sổ công nợ"
  assert.match(navRegistry, /id:\s*"finance"[\s\S]*label:\s*"Công nợ đối tác"/);
  assert.match(navRegistry, /id:\s*"partner-finance"[\s\S]*label:\s*"Sổ công nợ"/);

  // Partner search quick-select combobox on /finance/vendors
  assert.match(listView, /filterCatalogSearchOptions/);
  assert.match(listView, /role="combobox"/);
  assert.match(listView, /data-testid="vfin-partner-search-input"/);
  assert.match(listView, /data-testid="vfin-partner-search-listbox"/);
  assert.match(listView, /"Tất cả Vendor \/ CTV"/);
});

test("/finance/reports inline searchable Vendor / CTV combobox, login username search, kind reconciliation, and URL reload persistence", async () => {
  const catalogComboboxSrc = read("../ui/catalog-filter-combobox.tsx");
  const migrationSql = read("../../../supabase/migrations/20261208110000_vendor_finance_context_partner_login.sql");
  const {
    buildMonthlyReportPageUrlSearch,
    buildMonthlyReportPartnerFilterOptions,
    shouldKeepMonthlyPartnerForKind,
  } = await import("../../lib/vendor-finance/ui-model.ts");

  // 1. Source wiring on /finance/reports
  assert.doesNotMatch(monthlyReportView, /<select\s+id=\{vendorSelectId\}/);
  assert.match(monthlyReportView, /<CatalogFilterCombobox[\s\S]*?dataTestId="vfin-monthly-partner-combobox"/);
  assert.match(monthlyReportView, /allowClear/);
  assert.match(monthlyReportView, /allLabel="Tất cả Vendor \/ CTV"/);
  assert.match(monthlyReportView, /buildMonthlyReportPartnerFilterOptions\(/);
  assert.match(monthlyReportView, /shouldKeepMonthlyPartnerForKind\(/);
  assert.match(monthlyReportView, /buildMonthlyReportPageUrlSearch\(/);
  assert.match(monthlyReportView, /window\.history\.replaceState\(/);
  assert.match(catalogComboboxSrc, /allowClear\?: boolean/);
  assert.match(catalogComboboxSrc, /dataTestId\?: string/);

  // 2. Migration projects partner_accounts.username as account_username with strict ACL
  assert.match(migrationSql, /left join public\.partner_accounts pacc/);
  assert.match(migrationSql, /'account_username',\s*pacc\.username/);
  assert.match(
    migrationSql.toLowerCase(),
    /revoke all on function public\.vendor_finance_list_actor_context_options\(uuid, uuid\)\s+from public, anon, authenticated, service_role;/,
  );
  assert.match(
    migrationSql.toLowerCase(),
    /grant execute on function public\.vendor_finance_list_actor_context_options\(uuid, uuid\)\s+to service_role;/,
  );

  // 3. Partner options formatting, kind filtering, Vietnamese/login matching, and kind switch reset
  const sampleContext = {
    vendors: [
      {
        vendor_id: "VND-ACME",
        display_name: "Công ty Đại Phát",
        active: true,
        tax_type: "VAT",
        account_username: "daiphat.vd",
      },
    ],
    collaborators: [
      {
        collaborator_id: "CTV-007",
        display_name: "Nguyễn Văn Điệp",
        active: true,
        tax_type: "TNCN",
        account_username: "diep.vd",
      },
    ],
  };

  const allOptions = buildMonthlyReportPartnerFilterOptions(sampleContext, "ALL");
  assert.equal(allOptions.length, 2);
  assert.equal(allOptions[0].label, "[Vendor] Công ty Đại Phát (VND-ACME)");
  assert.equal(allOptions[1].label, "[CTV] Nguyễn Văn Điệp (CTV-007)");
  assert.match(allOptions[1].keywords, /diep\.vd/);

  const ctvOnlyOptions = buildMonthlyReportPartnerFilterOptions(sampleContext, "COLLABORATOR");
  assert.deepEqual(ctvOnlyOptions.map((o) => o.id), ["CTV-007"]);

  assert.equal(shouldKeepMonthlyPartnerForKind(sampleContext, "VND-ACME", "VENDOR"), true);
  assert.equal(shouldKeepMonthlyPartnerForKind(sampleContext, "VND-ACME", "COLLABORATOR"), false);
  assert.equal(shouldKeepMonthlyPartnerForKind(sampleContext, "CTV-007", "ALL"), true);
  assert.equal(shouldKeepMonthlyPartnerForKind(sampleContext, "CTV-007", "VENDOR"), false);

  // 4. URL query serialization round-trips selected partner for reload persistence
  const qs = buildMonthlyReportPageUrlSearch({
    periodMode: "month",
    month: "2026-12",
    partner_id: "CTV-007",
    partner_kind: "COLLABORATOR",
    group_by: "partner",
  });
  const parsedQs = new URLSearchParams(qs);
  assert.equal(parsedQs.get("month"), "2026-12");
  assert.equal(parsedQs.get("partnerId"), "CTV-007");
  assert.equal(parsedQs.get("partnerKind"), "COLLABORATOR");
  assert.equal(parsedQs.get("groupBy"), "partner");

  // 5. Interactive CatalogFilterCombobox harness: typing Vietnamese/login, keyboard arrows + Enter, Escape, and quick clear
  const Module = (await import("node:module")).default;
  const path = await import("node:path");
  const ts = (await import("typescript")).default;
  const ROOT = path.resolve(import.meta.dirname, "../../..");
  const origLoad = Module._load;
  const origTs = Module._extensions[".ts"];
  const origTsx = Module._extensions[".tsx"];

  const stateSlots = [];
  let stateCursor = 0;
  let dirty = false;
  const reactShim = {
    __esModule: true,
    useMemo: (fn) => fn(),
    useState(initial) {
      const idx = stateCursor++;
      if (!(idx in stateSlots)) stateSlots[idx] = typeof initial === "function" ? initial() : initial;
      const setter = (next) => {
        const val = typeof next === "function" ? next(stateSlots[idx]) : next;
        if (!Object.is(val, stateSlots[idx])) {
          stateSlots[idx] = val;
          dirty = true;
        }
      };
      return [stateSlots[idx], setter];
    },
  };
  const jsx = (type, props) => ({ type, props: props ?? {} });
  const collect = (node, out = []) => {
    if (!node || typeof node !== "object") return out;
    out.push(node);
    const ch = node.props?.children;
    if (Array.isArray(ch)) ch.forEach((c) => collect(c, out));
    else if (ch && typeof ch === "object") collect(ch, out);
    return out;
  };

  try {
    Module._load = function patched(request, parent, isMain) {
      if (request === "react") return reactShim;
      if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (request.startsWith("@/")) {
        return origLoad.call(this, path.join(ROOT, "src", request.slice(2)), parent, isMain);
      }
      return origLoad.call(this, request, parent, isMain);
    };
    for (const ext of [".ts", ".tsx"]) {
      Module._extensions[ext] = (mod, filename) => {
        const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
          fileName: filename,
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
            esModuleInterop: true,
            allowImportingTsExtensions: true,
          },
        });
        mod._compile(compiled.outputText, filename);
      };
    }

    const { CatalogFilterCombobox } = Module.createRequire(path.join(ROOT, "package.json"))(
      "./src/components/ui/catalog-filter-combobox.tsx",
    );

    let selectedPartner = "";
    const renderCombo = () => {
      let tree;
      let guard = 0;
      do {
        dirty = false;
        stateCursor = 0;
        tree = CatalogFilterCombobox({
          id: "partner-filter",
          dataTestId: "vfin-monthly-partner-combobox",
          label: "Đối tác (Vendor / CTV)",
          allLabel: "Tất cả Vendor / CTV",
          placeholder: "Gõ tên, mã hoặc login đối tác",
          allowClear: true,
          clearLabel: "Xóa bộ lọc đối tác",
          options: allOptions,
          value: selectedPartner,
          onChange: (next) => { selectedPartner = next; },
        });
      } while (dirty && guard++ < 8);
      return collect(tree);
    };

    let nodes = renderCombo();
    const getInput = () => nodes.find((n) => n.props?.["data-testid"] === "vfin-monthly-partner-combobox");
    const getOptions = () => nodes.filter((n) => n.props?.role === "option");

    // Focus opens listbox, typing "diep.vd" filters to [CTV] Nguyễn Văn Điệp (CTV-007)
    getInput().props.onFocus();
    nodes = renderCombo();
    assert.equal(getOptions().length, 3); // "Tất cả" + 2 partners

    getInput().props.onChange({ target: { value: "diep.vd" } });
    nodes = renderCombo();
    assert.deepEqual(getOptions().map((o) => o.props.children), ["[CTV] Nguyễn Văn Điệp (CTV-007)"]);

    // Keyboard ArrowDown + Enter selects CTV-007
    getInput().props.onKeyDown({
      key: "ArrowDown",
      nativeEvent: { isComposing: false },
      preventDefault: () => {},
    });
    nodes = renderCombo();
    getInput().props.onKeyDown({
      key: "Enter",
      nativeEvent: { isComposing: false },
      preventDefault: () => {},
    });
    nodes = renderCombo();
    assert.equal(selectedPartner, "CTV-007");
    assert.equal(getInput().props.value, "[CTV] Nguyễn Văn Điệp (CTV-007)");

    // Quick clear button resets to ""
    const clearBtn = nodes.find((n) => n.props?.["data-testid"] === "vfin-monthly-partner-combobox-clear");
    assert.ok(clearBtn);
    clearBtn.props.onClick();
    nodes = renderCombo();
    assert.equal(selectedPartner, "");

    // Typing accented "ĐẠI" + mouse click selects VND-ACME, Escape closes dropdown
    getInput().props.onFocus();
    nodes = renderCombo();
    getInput().props.onChange({ target: { value: "ĐẠI" } });
    nodes = renderCombo();
    assert.deepEqual(getOptions().map((o) => o.props.children), ["[Vendor] Công ty Đại Phát (VND-ACME)"]);
    getOptions()[0].props.onClick();
    nodes = renderCombo();
    assert.equal(selectedPartner, "VND-ACME");

    getInput().props.onFocus();
    nodes = renderCombo();
    assert.equal(getInput().props["aria-expanded"], true);
    getInput().props.onKeyDown({
      key: "Escape",
      nativeEvent: { isComposing: false },
      preventDefault: () => {},
    });
    nodes = renderCombo();
    assert.equal(getInput().props["aria-expanded"], false);
  } finally {
    Module._load = origLoad;
    Module._extensions[".ts"] = origTs;
    Module._extensions[".tsx"] = origTsx;
  }
});

test("VendorFinanceListView integrates period filter, 3-metric sub-ledger cards (partner & project views), conditional opening line, and dormant settled 0/0/0 collapse helper", async () => {
  assert.match(listView, /FinancePeriodFilterControls/);
  assert.match(listView, /vfin-list-period-bar/);
  assert.match(listView, /vfin-active-period-badge/);
  assert.match(listView, /vfin-subledger-card/);
  assert.match(listView, /vfin-project-subledger-row/);
  assert.match(listView, /vfin-subledger-opening/);
  assert.match(listView, /vfin-subledger-period-payable/);
  assert.match(listView, /vfin-subledger-period-paid/);
  assert.match(listView, /vfin-subledger-closing/);
  assert.match(listView, /vfin-toggle-settled-subledgers/);
  assert.match(listView, /Nợ trong kỳ/);
  assert.match(listView, /Đã thanh toán/);
  assert.match(listView, /Còn nợ/);
  assert.match(detailView, /parsePeriodSelectionFromSearch/);

  const Module = (await import("node:module")).default;
  const path = await import("node:path");
  const ts = (await import("typescript")).default;
  const ROOT = path.resolve(import.meta.dirname, "../../..");
  const origLoad = Module._load;
  const origTs = Module._extensions[".ts"];
  const origTsx = Module._extensions[".tsx"];

  try {
    Module._load = function patched(request, parent, isMain) {
      if (request === "next/link") {
        return { __esModule: true, default: "a" };
      }
      if (request.startsWith("@/")) {
        return origLoad.call(this, path.join(ROOT, "src", request.slice(2)), parent, isMain);
      }
      return origLoad.call(this, request, parent, isMain);
    };
    for (const ext of [".ts", ".tsx"]) {
      Module._extensions[ext] = (mod, filename) => {
        const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
          fileName: filename,
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
            jsx: ts.JsxEmit.ReactJSX,
            esModuleInterop: true,
            allowImportingTsExtensions: true,
          },
        });
        mod._compile(compiled.outputText, filename);
      };
    }

    const {
      isDormantSettledSubLedger,
      parseInitialVendorListPeriodFromSearch,
      partitionSubLedgersByActivity,
      toPeriodUrlApiParams,
      validateCustomPeriodRequest,
    } = Module.createRequire(path.join(ROOT, "package.json"))(
      "./src/components/vendor-finance/vendor-finance-list-view.tsx",
    );
    const { formatVndMinor, parsePeriodSelectionFromSearch } = await import(
      "../../lib/vendor-finance/ui-model.ts"
    );

    assert.deepEqual(parseInitialVendorListPeriodFromSearch(""), { mode: "current" });
    assert.equal(parsePeriodSelectionFromSearch(""), null);
    assert.deepEqual(parseInitialVendorListPeriodFromSearch("?periodMode=all"), { mode: "all" });
    assert.deepEqual(
      parseInitialVendorListPeriodFromSearch("?periodId=11111111-2222-4333-8444-555555555555"),
      { mode: "period", period_id: "11111111-2222-4333-8444-555555555555" },
    );
    assert.deepEqual(parseInitialVendorListPeriodFromSearch("?month=2026-12"), {
      mode: "month",
      month: "2026-12",
    });
    assert.deepEqual(
      parsePeriodSelectionFromSearch("?fromDate=2026-12-01&toDate=2026-12-31"),
      { mode: "custom", from_date: "2026-12-01", to_date: "2026-12-31" },
    );
    assert.deepEqual(toPeriodUrlApiParams({ mode: "current" }), { period_mode: "current" });
    assert.notEqual(
      validateCustomPeriodRequest({ mode: "custom", from_date: "", to_date: "2026-12-31" }),
      null,
    );
    assert.equal(
      validateCustomPeriodRequest({ mode: "custom", from_date: "2026-12-01", to_date: "2026-12-31" }),
      null,
    );
    assert.equal(formatVndMinor("-250000"), "-250.000 ₫");
    assert.equal(formatVndMinor("2746558040"), "2.746.558.040 ₫");

    const settledA = {
      id: "A",
      opening_balance_minor: "0",
      period_payable_minor: "0",
      period_paid_minor: "0",
      current_balance_minor: "0",
      overdue_payable_minor: "0",
      overdue_entry_count: 0,
    };
    const settledB = { ...settledA, id: "B" };
    const activePaidOff = {
      ...settledA,
      id: "C",
      period_payable_minor: "15000000",
      period_paid_minor: "15000000",
    };

    assert.equal(isDormantSettledSubLedger(settledA), true);
    assert.equal(isDormantSettledSubLedger(activePaidOff), false);

    // Sole 0/0/0 sub-ledger stays visible (no pointless 1-item collapse button)
    const sole = partitionSubLedgersByActivity([settledA]);
    assert.equal(sole.visibleByDefault.length, 1);
    assert.equal(sole.collapsibleSettled.length, 0);

    // 1 active (paid off in period!) + 2 dormant settled => 1 visible, 2 collapsed
    const mixed = partitionSubLedgersByActivity([activePaidOff, settledA, settledB]);
    assert.deepEqual(mixed.visibleByDefault.map((x) => x.id), ["C"]);
    assert.deepEqual(mixed.collapsibleSettled.map((x) => x.id), ["A", "B"]);

    // 0 active + 2 dormant settled => 0 visible, 2 collapsed behind "+ 2 sổ đã tất toán (0 ₫)"
    const allSettledMulti = partitionSubLedgersByActivity([settledA, settledB]);
    assert.equal(allSettledMulti.visibleByDefault.length, 0);
    assert.equal(allSettledMulti.collapsibleSettled.length, 2);
  } finally {
    Module._load = origLoad;
    Module._extensions[".ts"] = origTs;
    Module._extensions[".tsx"] = origTsx;
  }
});
