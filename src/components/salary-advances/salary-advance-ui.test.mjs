import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const layoutSource = readFileSync(
  new URL("../../app/salary-advances/layout.tsx", import.meta.url),
  "utf8"
);
const pageSource = readFileSync(
  new URL("../../app/salary-advances/page.tsx", import.meta.url),
  "utf8"
);
const workspaceSource = readFileSync(
  new URL("./salary-advance-workspace.tsx", import.meta.url),
  "utf8"
);
const uiModelSource = readFileSync(
  new URL("../../lib/salary-advance/salary-advance-ui-model.ts", import.meta.url),
  "utf8"
);

test("/salary-advances layout and page enforce server-side session and DIRECT_ENTRY_API_ENABLED gates", () => {
  assert.match(layoutSource, /resolveNavActorForAppShell/);
  assert.match(layoutSource, /<AppShell\s+actor=\{actor\}>\{children\}<\/AppShell>/);

  assert.match(pageSource, /resolveActorForRequest/);
  assert.match(pageSource, /decideSalaryAdvancePageAccess/);
  assert.match(pageSource, /process\.env\.DIRECT_ENTRY_API_ENABLED/);
  assert.match(pageSource, /redirect\(["']\/login\?next=%2Fsalary-advances["']\)/);
  assert.match(pageSource, /<SalaryAdvanceWorkspace\s*\/>/);
});

test("SalaryAdvanceWorkspace uses shared BI UI primitives and follows motion/storage/R2 hygiene", () => {
  for (const primitive of [
    "PageShell",
    "PageHeader",
    "Card",
    "CardHeader",
    "DataTableContainer",
    "FilterToolbar",
    "FormDialog",
    "CursorLoadMore",
    "StatusBadge",
    "StatusBanner",
    "EmptyState",
    "ErrorState",
    "Button",
    "useNotify",
  ]) {
    assert.match(
      workspaceSource,
      new RegExp(`\\b${primitive}\\b`),
      `Workspace must use shared primitive ${primitive}`
    );
  }

  for (const forbidden of [
    "localStorage",
    "sessionStorage",
    "window.confirm",
    "transition-all",
    "animate-spin",
    "animate-bounce",
    "animate-ping",
    "storage_key",
  ]) {
    assert.equal(
      workspaceSource.includes(forbidden),
      false,
      `Workspace must NOT contain forbidden token: ${forbidden}`
    );
  }
});

test("SalaryAdvanceWorkspace covers 'Yêu cầu tôi tạo' (PM), 'Cần xử lý' (Accountant), 'Đối chiếu ảnh nhận tiền', missing portrait warning & REVIEWED lock, and OCC 409 reload", () => {
  // Capability tabs
  assert.match(uiModelSource, /Yêu cầu tôi tạo/);
  assert.match(uiModelSource, /Cần xử lý/);
  assert.match(uiModelSource, /Giám sát toàn miền/);

  // Side-by-side comparison panel "Đối chiếu ảnh nhận tiền"
  assert.match(workspaceSource, /Đối chiếu ảnh nhận tiền/);
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-photo-comparison-panel"/
  );
  assert.match(
    workspaceSource,
    /grid-cols-1\s+lg:grid-cols-2/,
    "Comparison panel must be side-by-side on wide screens and stacked vertically on narrow screens"
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-worker-portrait-card"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-detail-upload-portrait-btn"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-missing-portrait-box"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-upload-portrait-btn"/
  );
  assert.match(workspaceSource, /docType:\s*"WORKER_PORTRAIT"/);
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-evidence-photo-card"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-missing-portrait-warning"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-confirm-reviewed-btn"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-request-retake-btn"/
  );

  // Action buttons gated strictly by availableActions (derived from server allowed_actions)
  assert.match(workspaceSource, /availableActions\.canApprove/);
  assert.match(workspaceSource, /availableActions\.canRequestInfo/);
  assert.match(workspaceSource, /availableActions\.canReject/);
  assert.doesNotMatch(
    workspaceSource,
    /salary-advance-action-handled-externally/
  );
  assert.match(workspaceSource, /availableActions\.canProvideInfo/);
  assert.match(workspaceSource, /availableActions\.canWithdraw/);
  assert.match(workspaceSource, /availableActions\.canPostMessage/);
  assert.match(workspaceSource, /comparisonModel\.canUploadEvidence/);
  assert.match(workspaceSource, /comparisonModel\.canReviewEvidence/);
  assert.match(workspaceSource, /!comparisonModel\.canConfirmReviewed/);

  // Timeline & 409 OCC reload handling
  assert.match(workspaceSource, /data-testid="salary-advance-timeline"/);
  assert.match(workspaceSource, /data-testid="salary-advance-conflict-banner"/);
  assert.match(workspaceSource, /handleConflictReload/);
  assert.match(workspaceSource, /Idempotency-Key/);
});

test("SalaryAdvanceWorkspace guards loadRequests, loadRequestDetail, and loadProjectWorkers against out-of-order responses and stale selections", () => {
  // Uses LatestRequestTracker with AbortSignal for all 3 async loaders
  assert.match(workspaceSource, /createLatestRequestTracker/);
  assert.match(workspaceSource, /requestsTrackerRef/);
  assert.match(workspaceSource, /detailTrackerRef/);
  assert.match(workspaceSource, /workersTrackerRef/);
  assert.match(workspaceSource, /signal:\s*req\.signal/);

  // Worker selection reconciliation never auto-selects nextWorkers[0]
  assert.match(workspaceSource, /reconcileSelectedWorkerEntryId/);
  assert.equal(
    workspaceSource.includes("nextWorkers[0].worker_entry_id"),
    false,
    "loadProjectWorkers must never auto-select nextWorkers[0].worker_entry_id"
  );

  // Active detail must be gated by resolveActiveRequestDetail(detail, selectedRequestId)
  assert.match(
    workspaceSource,
    /const\s+activeDetail\s*=\s*resolveActiveRequestDetail\(\s*detail\s*,\s*selectedRequestId\s*\)/
  );
  assert.match(
    workspaceSource,
    /evaluateEvidenceComparisonPanel\(\s*activeDetail/
  );
  assert.match(
    workspaceSource,
    /resolveAvailableRequestActions\(\s*activeDetail\?\.request\.allowed_actions\s*\)/
  );

  // Post-response UI updates in all 4 request-scoped mutation handlers must verify selectedRequestIdRef.current === targetRequest.request_id
  assert.match(workspaceSource, /resolveScopedMutationFailureOutcome/);
  assert.match(
    workspaceSource,
    /if\s*\(\s*selectedRequestIdRef\.current\s*!==\s*requestId\s*\)/,
    "handleConflictReload must guard against setting conflictBannerMessage when selectedRequestId has changed"
  );
  const selectedIdEqualMatches = workspaceSource.match(
    /selectedRequestIdRef\.current\s*===\s*targetRequest\.request_id/g
  );
  assert.ok(
    (selectedIdEqualMatches?.length ?? 0) >= 8,
    "All request-scoped mutation handlers must guard post-await UI updates with selectedRequestIdRef.current === targetRequest.request_id"
  );
});

test("SalaryAdvanceWorkspace renders a compact single-row desktop filter bar with wider search input, concise labels/options, responsive wrapping, and preserved filter behavior", () => {
  // FilterToolbar wraps the 4 filter controls inside a responsive grid that places all 4 on one row on desktop (lg:)
  // while giving the search input a wider track (1.65fr) than the 3 selects (1.05fr, 0.95fr, 0.95fr)
  assert.match(workspaceSource, /dataTestId="salary-advance-filter-toolbar"/);
  assert.match(workspaceSource, /data-testid="salary-advance-filter-grid"/);
  assert.match(
    workspaceSource,
    /grid\s+grid-cols-1\s+gap-2\.5\s+sm:grid-cols-2\s+lg:grid-cols-4\s+lg:items-end/,
    "Filter grid row 1 must wrap cleanly on mobile/tablet and place all 4 select/combobox controls evenly on desktop"
  );

  // Action buttons are compact and non-wrapping on the same desktop row
  assert.match(workspaceSource, /data-testid="salary-advance-apply-search-btn"/);
  assert.match(workspaceSource, /data-testid="salary-advance-refresh-btn"/);
  assert.match(workspaceSource, /whitespace-nowrap\s+shrink-0/);

  // Concise labels, searchable comboboxes for project & creator, and search placeholder
  assert.match(workspaceSource, /dataTestId="salary-advance-project-filter"/);
  assert.match(workspaceSource, /allLabel="Tất cả dự án"/);
  assert.match(workspaceSource, /dataTestId="salary-advance-creator-filter"/);
  assert.match(workspaceSource, /allLabel="Tất cả người tạo"/);
  assert.match(workspaceSource, /\{\s*value:\s*"ALL",\s*label:\s*"Tất cả trạng thái"\s*\}/);
  assert.match(workspaceSource, /\{\s*value:\s*"ALL",\s*label:\s*"Tất cả ảnh"\s*\}/);
  assert.match(workspaceSource, /placeholder="Tên \(có\/không dấu\), mã NLD, mã đợt, SĐT\.\.\."/);
  assert.match(
    workspaceSource,
    /htmlFor="salary-advance-search-input"[\s\S]*?>\s*Tìm NLĐ\s*<\/label>/
  );

  // Ensure verbose old option labels / placeholder are removed
  assert.equal(workspaceSource.includes("Tất cả dự án trong phạm vi"), false);
  assert.equal(workspaceSource.includes("Tất cả trạng thái yêu cầu"), false);
  assert.equal(workspaceSource.includes("Tất cả trạng thái ảnh nhận tiền"), false);
  assert.equal(
    workspaceSource.includes("Nhập mã nhân viên hoặc họ tên NLĐ..."),
    false
  );

  // Preserved filter state bindings and query params
  assert.match(workspaceSource, /fetchSalaryAdvanceRequestListPage/);
  assert.match(uiModelSource, /queryParams\.set\("project_id",\s*params\.projectFilter\)/);
  assert.match(
    uiModelSource,
    /queryParams\.set\("request_state",\s*params\.requestStateFilter\)/
  );
  assert.match(
    uiModelSource,
    /queryParams\.set\("evidence_review_state",\s*params\.evidenceStateFilter\)/
  );
  assert.match(
    uiModelSource,
    /queryParams\.set\("search",\s*params\.appliedSearch\.trim\(\)\)/
  );
});

test("SalaryAdvanceWorkspace prevents infinite request list loading by keying loadRequests on primitive tab identifiers and referentially stable badge counts", () => {
  assert.match(
    workspaceSource,
    /const\s+currentTabId\s*=\s*currentTabConfig\?\.id\s*\?\?\s*null/
  );
  assert.match(
    workspaceSource,
    /const\s+currentTabQueue\s*=\s*currentTabConfig\?\.queue\s*\?\?\s*null/
  );
  assert.match(
    workspaceSource,
    /},\s*\[\s*currentTabId\s*,\s*currentTabQueue\s*,\s*loadRequests\s*\]\s*\)/,
    "loadRequests effect must depend on primitive currentTabId and currentTabQueue instead of currentTabConfig object reference"
  );
  assert.match(workspaceSource, /updateTabBadgeCountsForTab/);
  assert.equal(
    workspaceSource.includes("[currentTabConfig, loadRequests]"),
    false,
    "loadRequests effect must not depend on currentTabConfig object reference"
  );
});

test("SalaryAdvanceWorkspace applies resolveSalaryAdvanceActorDisplayName consistently and never falls back to raw actor UUIDs", () => {
  assert.match(workspaceSource, /resolveSalaryAdvanceActorDisplayName/);
  for (const forbiddenUuidFallback of [
    "activeDetail.request.created_by_user_id",
    "comparisonModel.selectedEvidence.uploadedByUserId",
    "comparisonModel.selectedEvidence.reviewedByUserId",
    "ev.actor_user_id",
  ]) {
    assert.equal(
      workspaceSource.includes(forbiddenUuidFallback),
      false,
      `Workspace must not fall back to raw UUID field: ${forbiddenUuidFallback}`
    );
  }
});

test("SalaryAdvanceWorkspace renders mandatory payment method selection, self-owned bank account details, worker eligibility blocking banners, and BANK_TRANSFER receipt comparison", () => {
  // Mandatory payment method selector in Create Request dialog
  assert.match(workspaceSource, /data-testid="salary-advance-create-payment-method"/);
  assert.match(workspaceSource, /data-testid="salary-advance-payment-method-cash"/);
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-payment-method-bank-transfer"/
  );
  assert.match(workspaceSource, /data-testid="salary-advance-worker-bank-info"/);

  // Worker eligibility blocking in Create Request dialog and Detail view
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-worker-eligibility-banner"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-detail-worker-ineligible-banner"/
  );
  assert.match(workspaceSource, /data-testid="salary-advance-detail-payment-method"/);
  assert.match(workspaceSource, /data-testid="salary-advance-detail-bank-destination"/);

  // Comparison panel supports both CASH (worker portrait) and BANK_TRANSFER (bank destination + transfer receipt)
  assert.match(
    workspaceSource,
    /comparisonModel\.requiresWorkerPortraitComparison/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-bank-destination-card"/
  );
  assert.match(workspaceSource, /Chứng từ & Đối chiếu chuyển khoản/);
  assert.match(workspaceSource, /2\. Ảnh chuyển tiền cho NLĐ/);
  assert.match(workspaceSource, /Yêu cầu gửi lại ảnh/);
  assert.match(workspaceSource, /Đã đối chiếu ảnh hợp lệ/);
  const uploadFormPos = workspaceSource.indexOf(
    'data-testid="salary-advance-evidence-upload-form"'
  );
  const portraitCardPos = workspaceSource.indexOf(
    'data-testid="salary-advance-worker-portrait-card"'
  );
  assert.ok(
    uploadFormPos > 0 && portraitCardPos > uploadFormPos,
    "Upload form must be positioned above the side-by-side comparison grid"
  );
});

test("SalaryAdvanceWorkspace places PM and Accountant queue tabs/badges in compact PageHeader actions with role='tablist' strictly wrapping only tab buttons and CTA buttons outside tablist, removes redundant business notice banner clutter, exports filtered Excel for accountants, and hides OFF workers in picker", () => {
  // 1. Header action groups, accessible tablist isolation, & badges
  assert.match(workspaceSource, /data-testid="salary-advance-header-actions"/);
  assert.match(workspaceSource, /data-testid="salary-advance-header-tablist"/);
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-header-cta-actions"/
  );
  assert.match(
    workspaceSource,
    /data-testid=\{`salary-advance-tab-\$\{tab\.id\}`\}/
  );
  assert.match(
    workspaceSource,
    /data-testid=\{`salary-advance-tab-badge-\$\{tab\.id\}`\}/
  );
  assert.match(workspaceSource, /data-testid="salary-advance-open-create-btn"/);
  assert.match(workspaceSource, /data-testid="salary-advance-export-excel-btn"/);
  assert.match(workspaceSource, /Xuất Excel/);

  // Verify role="tablist" wraps ONLY visibleTabs -> HeaderTabButton and does NOT contain CTA buttons
  const tablistStart = workspaceSource.indexOf(
    'data-testid="salary-advance-header-tablist"'
  );
  const ctaGroupStart = workspaceSource.indexOf(
    'data-testid="salary-advance-header-cta-actions"'
  );
  assert.ok(tablistStart > 0, "Expected salary-advance-header-tablist in header");
  assert.ok(
    ctaGroupStart > tablistStart,
    "Expected salary-advance-header-cta-actions to be rendered outside and after salary-advance-header-tablist"
  );
  const tablistBlock = workspaceSource.slice(tablistStart, ctaGroupStart);
  assert.match(tablistBlock, /<HeaderTabButton/);
  assert.equal(
    tablistBlock.includes("salary-advance-open-create-btn"),
    false,
    "Create Request button must NOT be inside role='tablist'"
  );
  assert.equal(
    tablistBlock.includes("salary-advance-export-excel-btn"),
    false,
    "Export Excel button must NOT be inside role='tablist'"
  );

  // Verify badge count updates use serverBadgeCount, surface capped badge indicators (badge_count_capped / badge_counts_capped -> badgeDisplayText / data-badge-capped), and guard against filtered/paginated truncation
  assert.match(workspaceSource, /serverBadgeCount:\s*outcome\.data\.badge_count/);
  assert.match(
    workspaceSource,
    /serverBadgeCapped:\s*outcome\.data\.badge_count_capped/
  );
  assert.match(workspaceSource, /hasMore:\s*outcome\.data\.has_more/);
  assert.match(workspaceSource, /loadedContext\.badge_counts/);
  assert.match(workspaceSource, /loadedContext\.badge_counts_capped/);
  assert.match(workspaceSource, /updateTabBadgeCappedForTab/);
  assert.match(
    workspaceSource,
    /data-badge-capped=\{tab\.badgeCapped\s*\?\s*"true"\s*:\s*"false"\}/
  );
  assert.match(
    workspaceSource,
    /<StatusBadge\s+tone=\{badgeTone\}>\{tab\.badgeDisplayText\}<\/StatusBadge>/
  );
  assert.match(
    workspaceSource,
    /includeBadge:\s*Boolean\(options\?\.includeBadge\s*&&\s*!isAppend\)/
  );
  assert.match(uiModelSource, /queryParams\.set\("include_badge",\s*"1"\)/);
  assert.match(uiModelSource, /formatTabBadgeDisplayText/);

  // 2. Compact PageHeader without redundant static notice banner or description clutter
  const readyHeader = workspaceSource.slice(workspaceSource.lastIndexOf("<PageHeader"));
  assert.match(readyHeader, /<PageHeader\s+title="Ứng lương NLĐ"\s+actions=\{/);
  assert.equal(workspaceSource.includes('dataTestId="salary-advance-business-notice-banner"'), false);
  assert.equal(workspaceSource.includes("currentTabConfig.description"), false);

  // 3. Multi-role Excel export opens filter dialog and uses buildSalaryAdvanceExportUrl
  assert.match(workspaceSource, /buildSalaryAdvanceExportUrl/);
  assert.match(workspaceSource, /handleExportExcel/);
  assert.match(workspaceSource, /dataTestId="salary-advance-export-dialog"/);
  assert.match(workspaceSource, /data-testid="salary-advance-export-executed-only"/);
  assert.match(workspaceSource, /data-testid="salary-advance-export-payment-method"/);
  assert.match(workspaceSource, /data-testid="salary-advance-export-from-date"/);
  assert.match(workspaceSource, /data-testid="salary-advance-export-to-date"/);
  assert.match(workspaceSource, /context\?\.is_supervisory_viewer/);
  assert.match(uiModelSource, /\/api\/salary-advance\/requests\/export/);

  // 4. Worker picker filters out OFF workers while preserving remaining workers with explicit ineligibility reasons
  assert.match(workspaceSource, /filterSelectableProjectWorkers/);
  assert.match(
    workspaceSource,
    /\[Không đủ ĐK:\s*\$\{eligibility\.reasonLabels\.join\("; "\)\s*\|\|\s*eligibility\.statusLabel\}\]/
  );
  assert.match(uiModelSource, /isProjectWorkerHiddenFromPicker/);
});

test("SalaryAdvanceWorkspace renders work information (first work date + recruiter), 30-day advance summary card, and per-worker advance history modal with period filters and pagination", () => {
  // Work information in detail header
  assert.match(workspaceSource, /data-testid="salary-advance-detail-work-info"/);
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-detail-first-work-date"/
  );
  assert.match(workspaceSource, /data-testid="salary-advance-detail-recruiter"/);
  assert.match(workspaceSource, /Ngày đầu tiên làm việc/);
  assert.match(workspaceSource, /Người tuyển dụng/);
  assert.match(workspaceSource, /formatWorkDateVi/);
  assert.match(workspaceSource, /formatWorkerRecruiterLabel/);

  // 30-day advance summary card in Detail view & QLDA Create Request dialog
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-detail-30d-summary"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-detail-30d-count"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-detail-30d-amount"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-open-worker-history-btn"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-worker-work-info"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-worker-first-work-date"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-worker-recruiter"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-worker-30d-summary"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-worker-30d-count"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-worker-30d-amount"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-open-worker-history-btn"/
  );
  assert.match(workspaceSource, /LAST_30_DAYS/);
  assert.match(workspaceSource, /30 ngày gần nhất/);
  assert.match(workspaceSource, /sanitizeWorker30dSummary/);
  assert.match(workspaceSource, /Tóm tắt ứng lương 30 ngày gần nhất/);
  assert.match(workspaceSource, /SALARY_ADVANCE_30D_SUMMARY_RULE_NOTICE/);

  // Per-worker history modal / drawer
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-worker-history-dialog"/
  );
  assert.match(
    workspaceSource,
    /data-testid=\{`salary-advance-history-mode-\$\{opt\.mode\}`\}/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-history-month-input"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-history-from-date"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-history-to-date"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-history-apply-range-btn"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-worker-history-totals"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-worker-history-total-count"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-worker-history-total-amount"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-worker-history-table"/
  );
  assert.match(workspaceSource, /Ngày duyệt ứng/);
  assert.match(workspaceSource, /Ngày duyệt:/);
  assert.match(workspaceSource, /Tạo yêu cầu:/);
  assert.match(workspaceSource, /fetchSalaryAdvanceWorkerHistoryPage/);
  assert.match(workspaceSource, /historyTrackerRef/);
});

test("SalaryAdvanceWorkspace merges worker search and selection into a single searchable combobox", () => {
  assert.equal(
    workspaceSource.includes("salary-advance-worker-search"),
    false,
    "Separate worker search input must be removed once merged into the unified combobox"
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-worker"/
  );
  assert.match(workspaceSource, /role="combobox"/);
  assert.match(
    workspaceSource,
    /aria-controls="salary-advance-create-worker-listbox"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-worker-listbox"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-worker-clear"/
  );
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-create-worker-toggle"/
  );
  assert.match(workspaceSource, /moveTypeaheadIndex/);
  assert.match(workspaceSource, /typeaheadKeyAction/);
});

test("SalaryAdvanceWorkspace renders Borrowed CCCD badge and relationship-proof reminder across QLDA creation/upload and Accountant review without borrowed_reason", () => {
  assert.match(workspaceSource, /formatSalaryAdvanceBorrowedIdBadge/);
  assert.match(workspaceSource, /formatSalaryAdvanceBorrowedIdReminder/);
  assert.match(workspaceSource, /data-testid="salary-advance-create-borrowed-id-banner"/);
  assert.match(workspaceSource, /data-testid="salary-advance-detail-borrowed-id-banner"/);
  assert.match(workspaceSource, /data-testid="salary-advance-upload-borrowed-id-banner"/);
  assert.match(workspaceSource, /data-testid="salary-advance-review-borrowed-id-banner"/);
  assert.match(workspaceSource, /dataTestId="salary-advance-detail-borrowed-badge"/);
  assert.match(
    uiModelSource,
    /cho phép CK qua STK người thân\/chủ CCCD; QLDA cần tải kèm ảnh chứng minh mối quan hệ/
  );
  assert.equal(workspaceSource.includes("borrowed_reason"), false);
  assert.equal(uiModelSource.includes("borrowed_reason"), false);
});

test("SalaryAdvanceWorkspace renders anti-fraud multi-advance photo comparison strip and worker history photo grid", () => {
  assert.match(workspaceSource, /buildSalaryAdvanceHistoryEvidencePreviewUrl/);
  assert.match(workspaceSource, /data-testid="salary-advance-prior-photos-strip"/);
  assert.match(workspaceSource, /data-testid="salary-advance-prior-photo-compare"/);
  assert.match(workspaceSource, /data-testid="salary-advance-open-photo-grid-btn"/);
  assert.match(workspaceSource, /data-testid="salary-advance-history-view-toggle"/);
  assert.match(workspaceSource, /data-testid="salary-advance-history-view-photo-grid"/);
  assert.match(workspaceSource, /data-testid="salary-advance-history-photo-grid"/);
  assert.match(workspaceSource, /Lưới so sánh ảnh/);
  assert.match(workspaceSource, /buildSalaryAdvanceWorkerBankQrPreviewUrl/);
  assert.match(workspaceSource, /data-testid="salary-advance-worker-bank-qr-section"/);
  assert.match(workspaceSource, /data-testid="salary-advance-upload-bank-qr-btn"/);
});

test("Printable salary advance voucher page and component enforce auth gate, semantic @media print CSS, and 3-role signature blocks (Accountant, PM, Worker)", () => {
  const printPageSource = readFileSync(
    new URL("../../app/salary-advances/[requestId]/print/page.tsx", import.meta.url),
    "utf8"
  );
  const voucherViewSource = readFileSync(
    new URL("./salary-advance-voucher-view.tsx", import.meta.url),
    "utf8"
  );
  const voucherCssSource = readFileSync(
    new URL("./salary-advance-voucher.module.css", import.meta.url),
    "utf8"
  );

  // Server-side page gate matches /salary-advances
  assert.match(printPageSource, /resolveActorForRequest/);
  assert.match(printPageSource, /resolveSalaryAdvanceAccessForRequest/);
  assert.match(printPageSource, /decideSalaryAdvancePageAccess/);
  assert.match(printPageSource, /SalaryAdvanceVoucherView/);

  // Workspace exposes Print Voucher action link
  assert.match(workspaceSource, /buildSalaryAdvancePrintVoucherUrl/);
  assert.match(
    workspaceSource,
    /data-testid="salary-advance-action-print-voucher"/
  );
  assert.match(workspaceSource, /In phiếu ứng lương/);

  // Semantic printable voucher with branding, amount-in-words, cash acknowledgement, and 3 signature blocks
  assert.equal(
    voucherViewSource.includes('from "next/image"'),
    false,
    "Printable voucher must not rely on /_next/image optimizer; use BiBrandLogo direct static <img>"
  );
  assert.match(voucherViewSource, /BiBrandLogo/);
  assert.match(voucherViewSource, /useOrgBranding/);
  assert.match(voucherViewSource, /window\.print\(\)/);
  assert.match(voucherViewSource, /formatVndAmountInWordsVi/);
  assert.match(voucherViewSource, /data-testid="salary-advance-print-voucher-btn"/);
  assert.match(voucherViewSource, /data-testid="salary-advance-printable-voucher"/);
  assert.match(voucherViewSource, /data-testid="salary-advance-voucher-cash-ack"/);
  assert.match(voucherViewSource, /data-testid="salary-advance-voucher-sig-accountant"/);
  assert.match(voucherViewSource, /data-testid="salary-advance-voucher-sig-pm"/);
  assert.match(voucherViewSource, /data-testid="salary-advance-voucher-sig-worker"/);
  assert.match(voucherViewSource, /Kế toán dự án/);
  assert.match(voucherViewSource, /Quản lý dự án \(QLDA\)/);
  assert.match(voucherViewSource, /Người lao động/);

  // Print CSS hides controls and locks 3-column signature grid on A4
  assert.match(voucherCssSource, /@page/);
  assert.match(voucherCssSource, /@media print/);
  assert.match(voucherCssSource, /grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/);
});

test("SalaryAdvanceWorkspace eliminates left-column horizontal scroll, uses numbered pagination with completed-item auto-hide & vertical scroll, and renders 3-step decision guide on right column", () => {
  // Left column zero horizontal scroll + vertical scrollbar matching right column
  assert.match(workspaceSource, /overflow-x-hidden/);
  assert.match(workspaceSource, /overflow-y-auto/);
  assert.match(workspaceSource, /table-fixed/);
  assert.match(workspaceSource, /filterAndPaginateSalaryAdvanceRequests/);
  assert.match(workspaceSource, /data-testid="salary-advance-completion-filter"/);
  assert.doesNotMatch(workspaceSource, /data-testid="salary-advance-toggle-completed"/);
  assert.match(workspaceSource, /data-testid="salary-advance-list-pagination"/);
  assert.match(workspaceSource, /data-testid="salary-advance-page-prev"/);
  assert.match(workspaceSource, /data-testid="salary-advance-page-next"/);

  // Right column decision hierarchy & quick copy
  assert.match(workspaceSource, /buildSalaryAdvanceDecisionGuide/);
  assert.match(workspaceSource, /data-testid="salary-advance-decision-guide"/);
  assert.match(workspaceSource, /data-testid="salary-advance-copy-account-btn"/);
});

test("Batch printable salary advance vouchers route and view enforce auth gate, summary cover table, page breaks, and zero next/image optimizer dependency", () => {
  const batchPageSource = readFileSync(
    new URL("../../app/salary-advances/print-batch/page.tsx", import.meta.url),
    "utf8"
  );
  const batchViewSource = readFileSync(
    new URL("./salary-advance-batch-print-view.tsx", import.meta.url),
    "utf8"
  );

  assert.match(batchPageSource, /resolveActorForRequest/);
  assert.match(batchPageSource, /resolveSalaryAdvanceAccessForRequest/);
  assert.match(batchPageSource, /decideSalaryAdvancePageAccess/);
  assert.match(batchPageSource, /SalaryAdvanceBatchPrintView/);

  assert.match(workspaceSource, /data-testid="salary-advance-open-batch-print-btn"/);
  assert.match(workspaceSource, /dataTestId="salary-advance-batch-print-dialog"/);
  assert.match(workspaceSource, /buildSalaryAdvanceBatchPrintUrl/);

  assert.equal(batchViewSource.includes('from "next/image"'), false);
  assert.match(batchViewSource, /BiBrandLogo/);
  assert.match(batchViewSource, /SalaryAdvanceVoucherSheet/);
  assert.match(batchViewSource, /data-testid="salary-advance-batch-cover-sheet"/);
  assert.match(batchViewSource, /data-testid="salary-advance-batch-summary-table"/);
  assert.match(batchViewSource, /data-testid="salary-advance-batch-print-btn"/);
  assert.match(batchViewSource, /data-testid="salary-advance-batch-per-page-2"/);
  assert.match(batchViewSource, /data-testid="salary-advance-batch-per-page-1"/);
  assert.match(batchViewSource, /styles\.batchPageBreak/);
  assert.match(batchViewSource, /styles\.cutDivider/);
  assert.match(batchViewSource, /window\.print\(\)/);
});

test("SalaryAdvanceWorkspace wires zoomable ImageLightboxDialog for click-to-zoom inspection across all images", () => {
  const lightboxSource = readFileSync(
    new URL("../ui/image-lightbox-dialog.tsx", import.meta.url),
    "utf8"
  );
  assert.match(workspaceSource, /ImageLightboxDialog/);
  assert.match(workspaceSource, /setLightboxImage/);
  assert.match(workspaceSource, /cursor-zoom-in/);
  assert.match(lightboxSource, /data-testid="bi-image-lightbox"/);
  assert.match(lightboxSource, /data-testid="bi-image-lightbox-zoom-in"/);
  assert.match(lightboxSource, /data-testid="bi-image-lightbox-zoom-out"/);
  assert.match(lightboxSource, /data-testid="bi-image-lightbox-rotate"/);
});

test("SalaryAdvanceWorkspace gates Admin/BoD edit dialog strictly on can_admin_edit with CASH <-> BANK_TRANSFER switch and PATCH API route", () => {
  const routeSource = readFileSync(
    new URL("../../app/api/salary-advance/requests/[requestId]/route.ts", import.meta.url),
    "utf8"
  );
  assert.match(routeSource, /export async function PATCH/);
  assert.match(routeSource, /handlePatchSalaryAdvanceRequest/);
  assert.match(workspaceSource, /activeDetail\.request\.can_admin_edit/);
  assert.match(workspaceSource, /data-testid="salary-advance-action-admin-edit"/);
  assert.match(workspaceSource, /data-testid="salary-advance-admin-edit-dialog"/);
  assert.match(workspaceSource, /data-testid="salary-advance-admin-edit-method-cash"/);
  assert.match(workspaceSource, /data-testid="salary-advance-admin-edit-method-bank"/);
  assert.match(workspaceSource, /data-testid="salary-advance-admin-edit-reason"/);
  assert.match(workspaceSource, /method:\s*"PATCH"/);
});

test("Disbursing Accountant API route and Project Assignments governance card enforce server gates and expose global disbursement UI", () => {
  const disbursingRoute = readFileSync(
    new URL("../../app/api/salary-advance/disbursing-accountants/route.ts", import.meta.url),
    "utf8"
  );
  const governanceView = readFileSync(
    new URL("../vendor-finance/vendor-finance-governance-view.tsx", import.meta.url),
    "utf8"
  );
  assert.match(disbursingRoute, /export const runtime = "nodejs"/);
  assert.match(disbursingRoute, /export const dynamic = "force-dynamic"/);
  assert.match(disbursingRoute, /DIRECT_ENTRY_API_ENABLED/);
  assert.match(disbursingRoute, /handleGetSalaryAdvanceDisbursingAccountants/);
  assert.match(disbursingRoute, /handlePostSalaryAdvanceDisbursingAccountant/);
  assert.match(governanceView, /data-testid="salary-advance-disbursing-accountants-section"/);
  assert.match(governanceView, /data-testid="disbursing-accountant-candidate-select"/);
  assert.match(governanceView, /data-testid="disbursing-accountant-assign-btn"/);
  assert.match(workspaceSource, /is_disbursing_accountant/);
});

test("SalaryAdvanceWorkspace supports date filters, multi-select Gom chi & Gom bill, batch editing, and printable batch voucher", () => {
  const modalsSource = readFileSync(
    new URL("./salary-advance-disbursement-batch-modals.tsx", import.meta.url),
    "utf8"
  );
  const printViewSource = readFileSync(
    new URL("./salary-advance-disbursement-batch-print-view.tsx", import.meta.url),
    "utf8"
  );
  const printPageSource = readFileSync(
    new URL("../../app/salary-advances/disbursement-batches/[batchId]/print/page.tsx", import.meta.url),
    "utf8"
  );

  // Date filter controls on main workspace
  assert.match(workspaceSource, /data-testid="salary-advance-from-date-filter"/);
  assert.match(workspaceSource, /data-testid="salary-advance-to-date-filter"/);
  assert.match(workspaceSource, /data-testid="salary-advance-date-preset-today"/);

  // Batch multi-select bar + detail batch card + header CTA
  assert.match(workspaceSource, /data-testid="salary-advance-open-batches-manager-btn"/);
  assert.match(workspaceSource, /data-testid="salary-advance-batch-selection-bar"/);
  assert.match(workspaceSource, /data-testid="salary-advance-open-create-batch-btn"/);
  assert.match(workspaceSource, /data-testid="salary-advance-detail-batch-card"/);
  assert.match(workspaceSource, /data-testid="salary-advance-detail-view-batch-bill-btn"/);
  assert.match(workspaceSource, /data-testid="salary-advance-detail-print-batch-link"/);

  // Batch modals support create, edit mistaken selections, replace bill, cancel batch, and print
  assert.match(modalsSource, /dataTestId="salary-advance-create-batch-modal"/);
  assert.match(modalsSource, /dataTestId="salary-advance-batches-manager-modal"/);
  assert.match(modalsSource, /data-testid="salary-advance-save-batch-edit-btn"/);
  assert.match(modalsSource, /method:\s*"PATCH"/);
  assert.match(modalsSource, /method:\s*"DELETE"/);
  assert.match(modalsSource, /In bill gộp/);

  // Dedicated printable batch voucher page
  assert.match(printPageSource, /SalaryAdvanceDisbursementBatchPrintView/);
  assert.match(printViewSource, /data-testid="salary-advance-printable-disbursement-batch"/);
  assert.match(printViewSource, /PHIẾU CHI GỘP/);
  assert.match(printViewSource, /In kèm ảnh bill chuyển tiền/);
});

test("SalaryAdvanceWorkspace transition action popup displays disbursement amount & requester and gates Bill CK / Phiếu chi upload behind 'Xác nhận đã chi tiền' checkbox", () => {
  // Prominent context card inside transition dialog
  assert.match(workspaceSource, /data-testid="salary-advance-transition-summary"/);
  assert.match(workspaceSource, /data-testid="salary-advance-transition-amount"/);
  assert.match(workspaceSource, /data-testid="salary-advance-transition-requester"/);
  assert.match(workspaceSource, /Số tiền đợt chi/);
  assert.match(workspaceSource, /Người đề nghị \(QLDA\)/);

  // Checkbox & gated Bill CK / Phiếu chi upload control
  assert.match(workspaceSource, /resolveTransitionDisbursementUiState/);
  assert.match(workspaceSource, /data-testid="salary-advance-transition-disbursement-section"/);
  assert.match(workspaceSource, /data-testid="salary-advance-transition-confirm-disbursed-checkbox"/);
  assert.match(workspaceSource, /data-testid="salary-advance-transition-receipt-upload-btn"/);
  assert.match(workspaceSource, /data-testid="salary-advance-transition-receipt-input"/);
  assert.match(workspaceSource, /!transitionDisbursementUi\.uploadButtonEnabled/);
  assert.match(workspaceSource, /transitionDisbursementUi\?\.submitBlockedByCheckbox/);

  // Chains CONFIRM_DISBURSED and optional uploadSalaryAdvanceEvidenceBatch cleanly
  assert.match(workspaceSource, /shouldChainConfirmDisbursed/);
  assert.match(workspaceSource, /transitionDisburseIdempotencyKeyRef/);
  assert.match(workspaceSource, /URL\.revokeObjectURL/);

  // Migration #402 allows accountants to upload Phiếu chi on CASH requests too
  const migrationSource = readFileSync(
    new URL(
      "../../../supabase/migrations/20261229093000_salary_advance_accountant_upload_cash_voucher.sql",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(migrationSource, /salary_advance__internal_request_access/);
  assert.match(migrationSource, /salary_advance_reserve_evidence/);
  assert.match(migrationSource, /salary_advance_finalize_evidence/);
});

test("SalaryAdvanceWorkspace wires Quick Period Filter chips (Tuần này | Tháng này | Tháng trước | Tất cả), MM/YYYY month picker, and localStorage persistence helper", async () => {
  const periodModule = await import("./salary-advance-period-filter.ts");
  const periodSource = readFileSync(
    new URL("./salary-advance-period-filter.ts", import.meta.url),
    "utf8"
  );

  // Workspace UI hooks
  assert.match(workspaceSource, /data-testid="salary-advance-quick-period-bar"/);
  assert.match(workspaceSource, /SALARY_ADVANCE_QUICK_PERIOD_CHIPS/);
  assert.match(workspaceSource, /data-testid="salary-advance-period-month-select"/);
  assert.match(workspaceSource, /readSavedSalaryAdvancePeriodFilter/);
  assert.match(workspaceSource, /writeSavedSalaryAdvancePeriodFilter/);
  assert.match(periodSource, /localStorage/);

  // Exact quick chip labels
  assert.deepEqual(
    periodModule.SALARY_ADVANCE_QUICK_PERIOD_CHIPS.map((c) => c.label),
    ["Tuần này", "Tháng này", "Tháng trước", "Tất cả"]
  );

  // Quick period range calculations (2026-12-31 is Thursday)
  const thisWeek = periodModule.computeQuickPeriodRange("THIS_WEEK", "2026-12-31");
  assert.equal(thisWeek.fromDate, "2026-12-28");
  assert.equal(thisWeek.toDate, "2027-01-03");

  const thisMonth = periodModule.computeQuickPeriodRange("THIS_MONTH", "2026-12-31");
  assert.equal(thisMonth.fromDate, "2026-12-01");
  assert.equal(thisMonth.toDate, "2026-12-31");
  assert.equal(thisMonth.month, "2026-12");

  const lastMonth = periodModule.computeQuickPeriodRange("LAST_MONTH", "2026-01-15");
  assert.equal(lastMonth.fromDate, "2025-12-01");
  assert.equal(lastMonth.toDate, "2025-12-31");
  assert.equal(lastMonth.month, "2025-12");

  const allRange = periodModule.computeQuickPeriodRange("ALL", "2026-12-31");
  assert.equal(allRange.fromDate, "");
  assert.equal(allRange.toDate, "");

  // Month picker normalization & MM/YYYY formatting
  assert.equal(periodModule.normalizePeriodMonthInput("11/2026"), "2026-11");
  assert.equal(periodModule.normalizePeriodMonthInput("2026-11"), "2026-11");
  assert.equal(periodModule.formatPeriodMonthVi("2026-11"), "11/2026");
  assert.deepEqual(periodModule.computeMonthPeriodRange("02/2024"), {
    month: "2024-02",
    fromDate: "2024-02-01",
    toDate: "2024-02-29",
  });

  // Persistence round-trip + relative preset recomputation on subsequent visit
  const store = new Map();
  const fakeStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, v);
    },
  };
  periodModule.writeSavedSalaryAdvancePeriodFilter(thisMonth, fakeStorage);
  const restoredNextMonth = periodModule.readSavedSalaryAdvancePeriodFilter(
    "2027-01-10",
    fakeStorage
  );
  assert.deepEqual(restoredNextMonth, {
    preset: "THIS_MONTH",
    month: "2027-01",
    fromDate: "2027-01-01",
    toDate: "2027-01-31",
  });

  // Specific month persists exact month even when visiting later
  periodModule.writeSavedSalaryAdvancePeriodFilter(
    {
      preset: "MONTH",
      month: "2026-11",
      fromDate: "2026-11-01",
      toDate: "2026-11-30",
    },
    fakeStorage
  );
  const restoredFixedMonth = periodModule.readSavedSalaryAdvancePeriodFilter(
    "2027-01-10",
    fakeStorage
  );
  assert.deepEqual(restoredFixedMonth, {
    preset: "MONTH",
    month: "2026-11",
    fromDate: "2026-11-01",
    toDate: "2026-11-30",
  });
});
