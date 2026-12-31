/**
 * P2.5-W06 - Source/structure test cho Worker Operations UI.
 * (tsx khong import duoc bang node:test => kiem tra o muc source + test logic thuan trong
 *  src/lib/direct-entry/worker-operations-model.test.mjs)
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./worker-operations.tsx", import.meta.url), "utf8");
const catalogFilterCombobox = readFileSync(new URL("../ui/catalog-filter-combobox.tsx", import.meta.url), "utf8");
const directEntry = readFileSync(new URL("./direct-entry-live.tsx", import.meta.url), "utf8");
const changeRequestsWorkspace = readFileSync(
  new URL("./change-requests-workspace.tsx", import.meta.url), "utf8");
const page = readFileSync(
  new URL("../../app/direct-entry/workers/page.tsx", import.meta.url), "utf8");
const reviewer = readFileSync(
  new URL("./direct-entry-change-request-reviewer.tsx", import.meta.url), "utf8");
const workerDetailDialog = readFileSync(
  new URL("./worker-detail-dialog.tsx", import.meta.url), "utf8");
const registry = readFileSync(
  new URL("../../lib/navigation/registry.ts", import.meta.url), "utf8");

test("W06: la client component, khong import server-only hay ai-*", () => {
  assert.ok(source.includes('"use client"'));
  assert.equal(source.includes("server-only"), false);
  assert.equal(/from\s+["']@\/lib\/ai\//.test(source), false);
});

test("W06: ba tab khong tron quan he + tablist keyboard arrow/Home/End", () => {
  assert.match(source, /role="tablist"/);
  assert.match(source, /role="tab"/);
  assert.match(source, /role="tabpanel"/);
  assert.match(source, /visibleWorkerTabs\(allowedTabs\)/);
  assert.match(source, /tabs\.map\(/);
  for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) {
    assert.ok(source.includes(key), "thieu keyboard " + key);
  }
  assert.match(source, /aria-selected/);
  assert.match(source, /tabIndex=\{tab === value \? 0 : -1\}/);
});

test("W06: CTA de xuat chi render khi server propose_change; khong disable", () => {
  assert.match(source, /proposeCta\(row\)/);
  assert.match(source, /cta\.show \?/);
  // Khong co nut de xuat nao bi disable/aria-disabled.
  assert.equal(/disabled=\{!cta|aria-disabled/.test(source), false);
  // Khong suy quyen tu role/email/created_by/recruiter_id trong CODE (comment khong tinh).
  const code = source.split("\n").filter((line) => !/^\s*(\*|\/\/)/.test(line)).join("\n");
  for (const forbidden of ["role ===", "email", "created_by", "is_admin", "auth_subject", "app_user_id"]) {
    assert.equal(code.includes(forbidden), false, "khong duoc suy quyen tu " + forbidden);
  }
});

test("W06-R2: uploader/submission vs recruited|managed|all/directory dung projector that", () => {
  assert.match(source, /tabScope\(tab\)/);
  assert.match(source, /parseIntakeBatchPageResponse/);
  assert.match(source, /parseWorkerPageResponse/);
  assert.match(source, /workersQuery\(\{[\s\S]{0,80}scope, \.\.\.workerFilters, cursor/);
  assert.match(source, /intakeBatchesQuery\(\{/);
});

test("R1.1: Team tab uses the server-authorized team scope and direct edit uses the row signal", () => {
  assert.match(source, /visibleWorkerTabs\(/);
  assert.match(source, /initialWorkerTab\(actor, canSeeAllWorkers, canSeeTeamWorkers/);
  assert.match(source, /team: emptyTabPage\(\)/);
  assert.match(source, /const canDirectEdit = row\.allowed_actions\.direct_edit/);
  assert.match(source, /!canDirectEdit && cta\.show \?/);
  assert.doesNotMatch(source, /canPrivilegedEditWorkers|canPrivilegedEdit=|canDirectlyCorrectWorkers/);
  assert.match(source, /scope, \.\.\.workerFilters, cursor/);
  assert.match(page, /resolveAllowedWorkerOperationsTabs\(projection\)/);
  assert.match(page, /allowedTabs=\{allowedTabs\}/);
  assert.match(page, /workerOperationsTeamScopePredicate\(projection\)/);
  assert.match(page, /canSeeTeamWorkers=\{canSeeTeamWorkers\}/);
  assert.doesNotMatch(page, /canPrivilegedEditWorkers|canDirectlyCorrectWorkers/);
});

test("W06-R2: phan trang that - cursor, Tai them, append dedupe, reset khi doi tab/filter", () => {
  assert.match(source, /applyPage\(/);
  assert.match(source, /failLoad\(/);
  assert.match(source, /resetTabPage\(\)/);
  assert.match(source, /hasMore=\{/);
  assert.match(source, /Tải thêm/);
  assert.match(source, /loadMore\(/);
  assert.match(source, /workerRowKey|submissionRowKey/);
  // Doi tab/filter reset page cua scope tuong ung.
  assert.match(source, /setWorkerPages\(\(pages\) => \(\{ \.\.\.pages, \[next as WorkerScopeTab\]: resetTabPage\(\) \}\)\)/);
  assert.match(source, /setSubmissionPage\(resetTabPage\(\)\)/);
});

test("worker directory displays server-filtered totals, not only the loaded page", () => {
  assert.match(source, /summary: parsed\.summary/);
  assert.match(source, /data-testid="worker-filter-summary"/);
  assert.match(
    source,
    /data-testid="worker-filter-summary"[\s\S]{0,120}font-bold text-foreground/,
    "filter summary row must be styled bold and prominent",
  );
  for (const field of ["total_workers", "project_count", "recruiter_count"]) {
    assert.match(source, new RegExp("workerSummary\\." + field));
    assert.match(
      source,
      new RegExp(
        `<span className="text-red-600 dark:text-red-400">\\s*\\{workerSummary\\.${field}\\.toLocaleString\\("vi-VN"\\)\\}\\s*<\\/span>`,
      ),
      `summary count ${field} must be highlighted in red`,
    );
  }
  const summaryBlock =
    source.match(/data-testid="worker-filter-summary"[\s\S]*?<\/p>/)?.[0] ?? "";
  assert.equal(
    (summaryBlock.match(/text-red-600 dark:text-red-400/g) ?? []).length,
    3,
    "only the three summary numbers (total_workers, project_count, recruiter_count) are highlighted in red",
  );
  assert.match(source, /filters\.status === "" \? "Tất cả" : workerStatusLabel\(filters\.status\)/);
  assert.match(source, /workerProviderTypeLabel\(filters\.providerType\)/);
  assert.match(source, /data-testid="worker-filter-provider-type"/);
  assert.match(source, /data-testid="worker-filter-labor-type"/);
  assert.match(source, /data-testid="worker-filter-date-from"/);
  assert.match(source, /data-testid="worker-filter-date-to"/);
  assert.match(source, /data-testid="worker-filter-date-from"[\s\S]{0,200}showCalendarButton/);
  assert.match(source, /data-testid="worker-filter-date-to"[\s\S]{0,200}showCalendarButton/);
  assert.match(source, /resetSeq=\{dateFilterResetSeq\}/);
  assert.match(source, /!dateFilterValidity\.from \|\| !dateFilterValidity\.to|dateFilterValidity\.from &&\s*dateFilterValidity\.to/);
  assert.match(source, /data-testid="worker-clear-filters"/);
  assert.match(source, /validateWorkerDirectoryDateRange/);
  assert.match(source, /setWorkerSummary\(null\)/,
    "filter/tab changes clear the previous query's summary while the next response loads");
});

test("labor_type filter shares the desktop row with Dự án and Người tuyển, reuses catalog options, and stays separate from provider_type", () => {
  assert.match(source, /sortedActiveLaborTypes\(filterCatalog\?\.labor_types\)/);
  assert.match(source, /label htmlFor=\{laborTypeFilterId\}[\s\S]{0,120}Loại hình lao động/);
  assert.match(
    source,
    /data-testid="worker-filter-labor-type"[\s\S]{0,260}<option value="">Tất cả<\/option>[\s\S]{0,220}laborTypeFilterOptions\.map/,
  );
  assert.match(source, /changeFilter\("laborType", event\.target\.value\)/);
  assert.match(source, /changeFilter\("providerType", event\.target\.value\)/);
  assert.match(
    source,
    /lg:col-span-3"[\s\S]{0,1000}label="Dự án"[\s\S]{0,1000}lg:col-span-3"[\s\S]{0,1000}label="Người tuyển"[\s\S]{0,1000}flex flex-col gap-1 lg:col-span-3"[\s\S]{0,500}Loại hình lao động/,
  );
  // 2-row compact FilterToolbar omits actions prop and places Xóa bộ lọc immediately left of Cho nghỉ nhanh in summary
  assert.doesNotMatch(source, /<FilterToolbar\s+actions=/);
  assert.match(
    source,
    /data-testid="worker-clear-filters"[\s\S]{0,2500}data-testid="worker-quick-offboarding-start"/,
  );
});

test("R1.2-B: search is bounded, server-filtered, resets paging and omits the export hint", () => {
  assert.match(source, /<input id=\{searchId\} type="search"/);
  assert.match(source, /maxLength=\{100\}/);
  assert.match(source, /changeFilter\("search", event\.target\.value\)/);
  assert.match(source, /Xóa tìm kiếm/);
  assert.match(source, /Từ khóa/);
  assert.match(source, /Không tìm thấy người lao động phù hợp với từ khóa/);
  assert.match(source, /workerQueryGeneration\.current === workerPageGeneration/);
  assert.doesNotMatch(source, /không áp dụng từ khóa tìm kiếm/i);
});

test("R1.2-HF: Dự án and Người tuyển filters are searchable comboboxes over stable ids", () => {
  assert.match(source, /from "@\/components\/ui\/catalog-filter-combobox"/);
  assert.match(catalogFilterCombobox, /function CatalogFilterCombobox\(/);
  // Reuses the existing pure helpers; no new search library.
  assert.match(catalogFilterCombobox, /filterCatalogSearchOptions\(/);
  assert.match(catalogFilterCombobox, /moveTypeaheadIndex\(/);
  assert.match(catalogFilterCombobox, /typeaheadKeyAction\(/);
  assert.match(catalogFilterCombobox, /from "@\/lib\/direct-entry\/catalog-search"/);
  assert.match(catalogFilterCombobox, /from "@\/lib\/direct-entry\/typeahead"/);
  // Proper combobox/listbox ARIA plus an explicit no-results state.
  assert.match(catalogFilterCombobox, /role="combobox"/);
  assert.match(catalogFilterCombobox, /aria-autocomplete="list"/);
  assert.match(catalogFilterCombobox, /role="listbox"/);
  assert.match(catalogFilterCombobox, /role="option"/);
  assert.match(catalogFilterCombobox, /aria-activedescendant=/);
  assert.match(catalogFilterCombobox, /aria-expanded=\{open\}/);
  assert.match(catalogFilterCombobox, /Không có kết quả phù hợp/);
  // "Tất cả" clears the filter and the committed value is always a stable catalog id.
  assert.match(source, /allLabel="Tất cả dự án"/);
  assert.match(source, /allLabel="Tất cả người tuyển"/);
  assert.match(source, /onChange=\{\(nextValue\) => changeFilter\("projectId", nextValue\)\}/);
  assert.match(source, /onChange=\{\(nextValue\) => changeFilter\("recruiterId", nextValue\)\}/);
  // The typed text is a local query only; it never becomes a filter id.
  assert.doesNotMatch(source, /changeFilter\("projectId", (query|event\.target\.value)\)/);
  assert.doesNotMatch(source, /changeFilter\("recruiterId", (query|event\.target\.value)\)/);
  // Recruiter matching also covers the personnel/login code.
  assert.ok(source.includes("personnel_code"), "recruiter search includes the personnel code");
  // The old free-text-project selects are gone.
  assert.doesNotMatch(source, /<select id=\{projectFilterId\}/);
  assert.doesNotMatch(source, /<select id=\{recruiterFilterId\}/);
});

test("W06-R3 / T1A: 403 phai hien la bi tu choi (khong bien thanh 0); 200 rong moi la 0 NLĐ", () => {
  // Khong con nhanh return <AccessDenied /> trong component (chi con o page boundary).
  assert.equal(/return <AccessDenied \/>/.test(source), false);
  assert.equal(/return <TemporaryUnavailable \/>/.test(source), false);
  assert.doesNotMatch(source, /relationDenialIsEmpty\(scope, response\.status\)/);
  assert.match(source, /if \(response\.status !== 200\) \{\s*return httpFailure\(response\.status\);\s*\}/);
  assert.match(source, /0 người lao động trong quan hệ này\./);
  assert.match(source, /text-red-700/);
  // P2.5-HF-R3: trang thai "khong co du lieu" la THONG TIN (mau rieng), khong dung xanh la
  // (de khong bi doc thanh "thanh cong") va khong dung do (danh rieng cho loi).
  assert.match(source, /const infoClass =/);
  assert.match(source, /text-sky-800/);
  assert.match(source, /<p role="status" className=\{infoClass\}>/);
  assert.equal(/border-emerald-500\/30 bg-emerald-500\/10/.test(source), false,
    "empty state khong con dung nen xanh la");
  // Moi tab giu page state rieng.
  assert.match(source, /workerPages\[scope as WorkerScopeTab\]/);
  assert.match(source, /submissionPage\.state/);
});

test("R1.2-A: worker management removes the request panel and keeps Direct Entry workflow", () => {
  for (const requestOnly of [
    "DirectEntryChangeRequestList", "DirectEntryChangeRequestReviewer", "requestPage",
    "reloadRequestPage", "requestsQuery", "WORKER_REQUEST_PAGE_SIZE",
  ]) assert.doesNotMatch(source, new RegExp(requestOnly), requestOnly);
  assert.doesNotMatch(directEntry, /<DirectEntryChangeRequestList/);
  assert.doesNotMatch(directEntry, /<DirectEntryChangeRequestReviewer/);
  assert.match(changeRequestsWorkspace, /<DirectEntryChangeRequestList/);
  assert.match(changeRequestsWorkspace, /<DirectEntryChangeRequestReviewer/);
  assert.match(source, /buildChangeRequestItem/,
    "the existing proposal action remains available where direct edit is not authorized");
});

test("P2.5-HF-R3: khong con cau hua ve quyen pham vi toan bo", () => {
  const model = readFileSync(
    new URL("../../lib/direct-entry/worker-operations-model.ts", import.meta.url), "utf8");
  assert.equal(model.includes("chỉ admin và BoD/Kế toán có quyền phạm vi toàn bộ"), false);
  assert.equal(/có quyền phạm vi toàn bộ/.test(model), false);
  assert.match(model, /all: "Toàn bộ người lao động đã gửi\."/);
});

test("W06-R2: initial tab tu actor projection server-side", () => {
  assert.match(source, /initialWorkerTab\(actor, canSeeAllWorkers, canSeeTeamWorkers/);
  assert.match(source, /actor\?: WorkerOperationsActor \| null/);
  assert.equal(/app_user_id|auth_subject/.test(source.split("\n")
    .filter((line) => !/^\s*(\*|\/\/)/.test(line)).join("\n")), false,
  "khong nhan auth_subject/app_user_id tu client");
});

test("W06: pending/last decision + conflict/reload tu server version", () => {
  assert.match(workerDetailDialog, /pendingRequestLabel\(row\)/);
  assert.match(workerDetailDialog, /lastDecisionLabel\(row\)/);
  assert.match(source, /setConflict\(WORKER_CONFLICT_MESSAGE\)/);
  assert.match(source, /response\.status === 409/);
  assert.match(source, /Tải lại dữ liệu/);
});

test("HF WorkerTable: consolidates to 5 zero-overflow columns displaying labor_type_display without Yêu cầu", () => {
  const tableStart = source.indexOf("function WorkerTable(");
  const tableEnd = source.indexOf("const DIRECT_EDIT_FILE_KINDS", tableStart);
  assert.ok(tableStart >= 0 && tableEnd > tableStart);
  const tableSource = source.slice(tableStart, tableEnd);

  assert.match(tableSource, /table-fixed/);
  assert.match(tableSource, />Người lao động<\/th>/);
  assert.match(tableSource, />Dự án & Đợt làm việc<\/th>/);
  assert.match(tableSource, />Người tuyển<\/th>/);
  assert.match(tableSource, />Trạng thái<\/th>/);
  assert.match(tableSource, />Thao tác<\/th>/);
  assert.match(
    tableSource,
    /data-testid="worker-row-labor-type">\s*\{row\.labor_type_display\}/,
  );
  assert.match(tableSource, /data-testid="worker-row-active-loan-out-badge"/);
  assert.match(tableSource, /!whitespace-normal/);
  assert.doesNotMatch(tableSource, />Yêu cầu<\/th>|data-label="Yêu cầu"/);
  assert.doesNotMatch(tableSource, /pendingRequestLabel|lastDecisionLabel/);
});

test("W06: khong hien UUID tho trong UI", () => {
  // entry_id chi duoc dung lam React key, khong bao gio render thanh noi dung.
  assert.equal(/>\{row\.entry_id\}</.test(source), false, "khong render entry_id");
  assert.equal(/>\{row\.recruiter_id\}</.test(source), false, "khong render recruiter_id");
  // UUID chi xuat hien trong key={...} (khong phai text) hoac duong dan API.
  const rendered = source.match(/>\{[^}]*\.(entry_id|recruiter_id|request_id|submission_id)[^}]*\}</g) ?? [];
  assert.deepEqual(rendered, [], "khong render UUID tho");
  assert.match(source, /row\.recruiter_display/);
  assert.match(source, /row\.display_name/);
});

test("W06: copy nghiep vu dung 'Thong tin tai khoan ngan hang'", () => {
  assert.match(source, /BANK_ACCOUNT_SECTION_LABEL/);
  assert.equal(/Thông tin thanh toán/.test(source), false, "khong goi la thanh toan");
  assert.equal(/chi tiền|giao dịch/i.test(source), false);
});

test("W06: a11y - filter co label, dialog focus/escape khong mutation", () => {
  assert.match(source, /<label htmlFor=\{filterId\}/);
  assert.match(source, /<Dialog\.Root/);
  assert.match(source, /<Dialog\.Title/);
  assert.match(source, /<Dialog\.Description/);
  assert.match(source, /onSubmit=\{/);
  assert.match(source, /required aria-required="true"/);
  assert.match(source, /if \(!open && !busy\) onOpenChange\(false\)/);
});

test("W06 hotfix: modal opaque, correctly layered, scroll body only, theme tokens are real", () => {
  assert.match(source, /Dialog\.Overlay className="fixed inset-0 z-40 (?:bg-black\/50|bg-\[var\(--backdrop\)\][^"]*)"/);
  assert.match(source, /z-50 flex max-h-\[calc\(100dvh-2rem\)\]/);
  assert.match(source, /overflow-hidden rounded-2xl border border-border bg-surface/);
  assert.match(source, /min-h-0 flex-1 space-y-4 overflow-y-auto/);
  assert.match(source, /<footer className="flex shrink-0/);
  for (const invalidToken of [
    "bg-card", "border-input", "text-primary-foreground", "text-muted-foreground",
    "text-destructive", "bg-destructive",
  ]) {
    assert.equal(source.includes(invalidToken), false, "unsupported theme token: " + invalidToken);
  }
});

test("W06 hotfix: status choices use loaded baseline and a bounded VnDateField input", () => {
  assert.match(source, /allowedWorkStatusTargets\([\s\S]{0,80}baseline\?\.status \?\? null/);
  assert.match(source, /projectWorkerDetailsForProposal\(row\.worker_details\)/);
  assert.match(source, /expectedVersion: baseline\.version/);
  assert.match(source, /<VnDateField id="worker-effective-date"/);
  assert.doesNotMatch(source, /type="date"/);
  assert.match(source, /baseline\?\.effectiveDate/);
  assert.match(source, /baseline\?\.subsequentEpisodeFirstWorkDate/);
  assert.match(source, /setEffectiveDate\(value\?\.suggestedOffDate \?\? hcmTodayDate\(\)\)/);
  assert.match(source, /propose-drawer-transfer-off-date-hint/);
});

test("W06: mobile - bang cuon ngang, min-width, khong hover-only action", () => {
  assert.match(source, /overflow-x-auto/);
  assert.match(source, /min-w-\[/);
  assert.equal(/group-hover:|hover:opacity|opacity-0/.test(source), false);
});

test("W06: page boundary cung flag + actor resolver nhu /direct-entry", () => {
  assert.match(page, /isDirectEntryUiEnabled\(process\.env\.DIRECT_ENTRY_UI_ENABLED\)/);
  assert.match(page, /decideWorkerOperationsPageAccess/);
  assert.match(page, /workerOperationsAllScopePredicate/);
  assert.match(page, /workerOperationsTeamScopePredicate/);
  assert.match(page, /canSeeAllWorkers=\{canSeeAllWorkers\}/);
  assert.match(page, /canSeeTeamWorkers=\{canSeeTeamWorkers\}/);
  assert.doesNotMatch(page, /workerOperationsReviewPredicate|canReview/);
  assert.match(page, /case "NOT_FOUND":[\s\S]{0,40}notFound\(\)/);
  assert.match(page, /resolveSafeWorkersLoginNext\(/);
  assert.match(page, /redirect\(`\/login\?next=\$\{encodeURIComponent\(safeNext\)\}`\)/);
  assert.match(page, /parseWorkerOperationsDeepLink\(/);
  assert.match(page, /initialEntryId=\{deepLink\.initialEntryId\}/);
  assert.match(page, /case "ALLOW":[\s\S]{0,1600}<WorkerOperations/);
});

test("W06: nav entry 'worker-operations' duoc dang ky trong registry hien co", () => {
  assert.match(registry, /id: "worker-operations"/);
  assert.match(registry, /path: "\/direct-entry\/workers"/);
  assert.match(registry, /label: "Danh sách NLĐ"/);
});

test("W06-R1: Worker Operations stays a directory and does not embed the Direct Entry editor", () => {
  assert.doesNotMatch(source, /DirectEntryChangeRequestList|DirectEntryChangeRequestReviewer/);
  assert.doesNotMatch(source, /canViewRequests|requestPage|reloadRequestPage/);
  assert.equal(/DirectEntryLive|DirectEntryShell|DirectEntrySpreadsheetGrid/.test(source), false);
});

test("W06-R2: Direct Entry approve/reject refreshes authoritative workflow state", () => {
  assert.match(changeRequestsWorkspace, /const reloadAfterChangeRequestMutation = useCallback\(async \(/);
  assert.match(changeRequestsWorkspace, /onDecided=\{\(message\) => \{[\s\S]{0,80}reloadAfterChangeRequestMutation\(message/);
  assert.doesNotMatch(
    changeRequestsWorkspace,
    /onDecided=\{[\s\S]*?items:\s*requestPage\.items[\s\S]*?\}\}/,
    "decision callback must not re-apply the stale pre-decision page",
  );
});

test("W06-R2: selecting the active tab does not reset it without triggering a fetch", () => {
  assert.match(source, /function selectTab\([\s\S]*?if \(next === tab && !onlyUnattached\) \{[\s\S]*?return;[\s\S]*?\}/);
});

test("W06-R1: proposal drawer reuses ENTRY_FIELD, PAYMENT and WORK_STATUS builders", () => {
  assert.match(source, /buildEntryFieldProposal/);
  assert.match(source, /buildPaymentProposal/);
  assert.match(source, /buildWorkStatusProposal/);
  assert.match(source, /buildChangeRequestItem/);
  assert.match(source, /WORKER_PROPOSE_TARGETS\.map/);
  // Khong tu viet lai validation song song.
  assert.equal(/validateWorkerDetails\(/.test(source), false, "dung builder, khong lap validator");
  assert.match(source, /workerEntryFormFromBaseline/);
  assert.match(source, /worker-employee-code/);
  assert.match(source, /worker-project/);
  assert.match(source, /worker-first-work-date/);
  assert.match(source, /worker-recruiter/);
  assert.match(source, /worker-labor-type/);
  // Chi kiem tra proposal drawer; export dialog ben duoi duoc phep noi ro cot CCCD.
  const proposalStart = source.indexOf("function ProposeDrawer(");
  const proposalEnd = source.indexOf("/** Tai Blob", proposalStart);
  assert.ok(proposalStart >= 0 && proposalEnd > proposalStart);
  assert.equal(/DOCUMENT|CCCD/.test(source.slice(proposalStart, proposalEnd)), false);
});

test("HF-R4: proposal preloads and exposes each ENTRY_FIELD value", () => {
  assert.match(source, /Dữ liệu hiện tại được nạp sẵn/);
  assert.match(source, /Hồ sơ hiện tại/);
  assert.match(source, /WORKER_FORM_FIELDS\.map/);
  assert.match(source, /field === "gender"/);
  for (const label of [
    "Mã người lao động", "Dự án", "Ngày bắt đầu làm việc", "Người tuyển / Vendor",
    "Loại hình lao động", "Trạng thái làm việc",
  ]) {
    assert.ok(source.includes(label), "missing current-profile label: " + label);
  }
  assert.match(source, /id="worker-display-name"[\s\S]{0,180}value=\{entryForm\.workerDetails\.display_name\}/);
  assert.match(source, /<select id="bank-id"/);
  assert.match(source, /catalog\?\.banks/);
  assert.match(source, /useState<WorkerProposeTarget>\("WORKER"\)/);
});

test("R1.2-C: direct correction and proposal CTAs follow the server-projected row action", () => {
  assert.match(source, /const canDirectEdit = row\.allowed_actions\.direct_edit/);
  assert.match(source, /!canDirectEdit && cta\.show \?/);
  assert.match(source, /canDirectEdit \? \(/);
  assert.doesNotMatch(source, /canPrivilegedEditWorkers|canPrivilegedEdit=|canDirectlyCorrectWorkers/);
  assert.match(source, /\/privileged-edit/);
  assert.match(source, /mode === "correction" \|\| target === "WORK_STATUS"/);
  assert.match(source, /patch\.employment_status = status\.proposal/);
  assert.match(source, /Giữ nguyên trạng thái/);
});

test("quick offboarding reuses direct-edit authorization, OCC, and status proposal validation", () => {
  assert.match(source, /Cho nghỉ nhanh/);
  assert.match(source, /selectedQuickOffboardingIds/);
  assert.match(source, /canSelectQuickOffboardingWorker\(row\)/);
  assert.match(source, /buildWorkStatusProposal\([\s\S]*?status: "OFF"/);
  assert.match(source, /expected_entry_version: row\.entry_version/);
  assert.match(source, /patch: \{ employment_status: status\.proposal \}/);
  assert.match(source, /privileged-edit/);
  assert.match(source, /Lý do nghỉ/);
  assert.match(source, /Đã chọn \{quickOffboardingIds\.size\} NLĐ; lựa chọn được giữ khi tải thêm\./);
  const loadMoreStart = source.indexOf("async function loadMore<T>(");
  const selectTabStart = source.indexOf("function selectTab(", loadMoreStart);
  assert.ok(loadMoreStart >= 0 && selectTabStart > loadMoreStart);
  assert.doesNotMatch(source.slice(loadMoreStart, selectTabStart), /setQuickOffboardingIds/);
});

test("R1.1: B-owned action reasons are optional while OFF leave reason stays required", () => {
  assert.doesNotMatch(source, /<textarea id=\{reasonId\} required/);
  assert.doesNotMatch(source, /Lý do là bắt buộc\./);
  assert.match(source, /const actionReason = trimmed === "" \? null : trimmed/);
  assert.match(source, /reason: actionReason/);
  assert.match(source, /buildWorkerExportRequest\(\{[\s\S]{0,100}reason: reason\.trim\(\) === "" \? null : reason\.trim\(\)/);
  assert.match(source, /exportScopeForTab\(tab\)/);
  assert.doesNotMatch(source, /<textarea id=\{reasonId\} required aria-required="true"/);
  assert.match(source, /id="worker-leave-reason"[\s\S]{0,100}required aria-required="true"/);
});

test("W06: reviewer UI dung authority backend (can_decide), khong suy tu role client", () => {
  assert.match(reviewer, /can_decide/);
  for (const forbidden of ["role ===", "is_reviewer", "email"]) {
    assert.equal(reviewer.includes(forbidden), false, "reviewer khong duoc suy quyen tu " + forbidden);
  }
});

test("HF-R5A: loi tai them phai duoc bao cho nguoi dung, khong duoc im lang", () => {
  // Truoc R5A: httpFailure tra message null cho 5xx/network nen failLoad giu state "ready"
  // voi message null => khong co gi hien ra sau khi bam "Tai them".
  assert.equal(/state: "unavailable", message: null/.test(source), false);
  assert.equal(source.includes("message: null"), false, "khong con nhanh nao bo trong message");
  assert.match(source, /message: WORKER_LOAD_FAILED_MESSAGE/);
  assert.match(source, /activePage.state === "ready" && activePage.message !== null/);
  assert.doesNotMatch(source, /requestPage.state/);
  assert.match(source, /<span>{activePage.message}<\/span>/);
});

test("HF-R5A: catalog bi tu choi (403) la gioi han quyen, khong phai loi he thong", () => {
  assert.match(source, /const CATALOG_DENIED = "CATALOG_DENIED"/);
  assert.match(source, /const CATALOG_UNAVAILABLE = "CATALOG_UNAVAILABLE"/);
  assert.match(source, /result.status === 403\) throw new Error\(CATALOG_DENIED\)/);
  assert.match(source, /filterCatalogState === "denied" \? \(/);
  assert.match(source, /filterCatalogState === "unavailable" \? \(/);
  // Denied dung mau thong tin (sky) + role=status; unavailable dung loi do (role=alert).
  assert.match(source, /role="status" className=\{infoClass\}>[\s\S]{0,220}không có quyền đọc danh mục/);
  assert.match(source, /role="alert" className=\{errorClass\}>[\s\S]{0,120}Không tải được danh mục/);
  // Drawer nhan cung mot su that: fail-closed tren gia tri hien tai, khong tu suy quyen.
  assert.match(source, /catalogDenied={filterCatalogState === "denied"}/);
  assert.match(source, /catalogDenied: boolean/);
  assert.match(source, /catalog === undefined && catalogDenied/);
  assert.match(source, /disabled=\{loading \|\| catalog === undefined\}/);
});

test("HF-R5A: dong drawer phai tra focus ve dung nut da mo", () => {
  // Radix Dialog chi tu tra focus khi co Dialog.Trigger; drawer nay mo bang state nen
  // phai tu ghi nho nut mo (cung cach reviewer dang dung).
  assert.match(source, /const drawerOpenerRef = useRef<HTMLElement \| null>\(null\)/);
  assert.match(source, /onClick=\{\(event\) => onPropose\(row, event\.currentTarget\)\}/);
  assert.match(source, /onClick=\{\(event\) => onCorrect\(row, event\.currentTarget\)\}/);
  assert.match(source, /openerRef: \{ current: HTMLElement \| null \}/);
  assert.match(source, /onCloseAutoFocus=\{\(event\) => \{[\s\S]{0,220}opener\.isConnected[\s\S]{0,120}opener\.focus\(\)/);
  assert.match(source, /openerRef=\{drawerOpenerRef\}/);
});

test("HF-R5A-R1: submission network rejection uses the canonical message", () => {
  assert.equal(/failLoad\([^)]*\bnull\b/.test(source), false, "khong con failLoad voi message null");
  assert.equal(source.includes(String.fromCharCode(34) + "unavailable" + String.fromCharCode(34) + ", null"),
    false, "khong con nhanh nao bo trong message");
  // Initial submission rejection uses the shared canonical message.
  assert.equal((source.match(/failLoad\(page, "unavailable", WORKER_LOAD_FAILED_MESSAGE\)/g) ?? []).length, 1);
  assert.match(source, /setSubmissionPage\(\(page\) => failLoad\(page, "unavailable", WORKER_LOAD_FAILED_MESSAGE\)\)/);
  // Khong tao message/helper thu hai.
  assert.equal(/const [A-Z_]*LOAD_FAILED[A-Z_]* = "/.test(source), false);
  // Giu rows da tai + co retry trong danh sach va submission.
  assert.equal((source.match(/onClick=\{\(\) => void reload\(\)\}/g) ?? []).length >= 2, true);
  assert.equal((source.match(/Thử lại/g) ?? []).length >= 2, true);
});

test("HF Worker Profile: Xem chi tiết chỉ đọc; Sửa trực tiếp đủ cá nhân, công việc, ngân hàng, tài liệu và tách trạng thái lỗi", () => {
  const detailDialogCall = source.match(/<WorkerDetailDialog[\s\S]*?\n      \/>/)?.[0] ?? "";
  assert.ok(detailDialogCall.length > 0);
  assert.doesNotMatch(detailDialogCall, /canUploadDocuments/);

  // Sửa trực tiếp hiển thị phần ngân hàng, trạng thái làm việc và tài liệu hồ sơ
  assert.match(source, /mode === "correction" \|\| \(mode === "proposal" && target === "PAYMENT"\)/);
  assert.match(source, /patch\.payment = paymentBuilt\.proposal/);
  assert.match(source, /mode === "correction" \? \(\s*<DirectEditFilesSection/);
  assert.match(source, /data-testid="direct-edit-profile-status"/);
  assert.match(source, /data-testid="direct-edit-documents-section"/);
  assert.match(source, /data-testid=\{"direct-edit-doc-input-" \+ kind\}/);
  assert.match(source, /data-testid=\{"direct-edit-doc-status-" \+ kind\}/);
  assert.match(source, /data-testid=\{"direct-edit-doc-retry-" \+ kind\}/);
  assert.match(source, /Thử lại tệp này/);
  // Không log và không hiển thị tên file nhạy cảm
  assert.doesNotMatch(source, /console\.(log|info|warn|error)/);
  assert.doesNotMatch(source, /\.name\b/);
});

test("HF Edit Values: Sửa trực tiếp bỏ các bộ chọn trạng thái dữ liệu, dùng ô nhập trực tiếp, VnDateField dd/mm/yyyy và combobox ngân hàng VietQR", () => {
  // mode === "correction" renders direct value inputs without state dropdowns
  assert.match(source, /mode === "correction" \? \(\s*field === "gender"/);
  assert.match(source, /field === "date_of_birth" \|\| field === "national_id_issued_at"/);
  assert.match(source, /<VnDateField id=\{"worker-" \+ field\}/);
  assert.doesNotMatch(source, /type="date"/);
  assert.match(source, /<DirectEditBankCombobox/);
  assert.match(source, /buildDirectEditEntryFieldProposal\(/);
  assert.match(source, /buildDirectEditPaymentPatch\(/);
  assert.match(source, /directEditWorkerFormFromBaseline\(entryBaseline\)/);
  assert.match(source, /mergeVietQrBankCatalog\(/);
  assert.match(source, /role="combobox"/);
  assert.match(source, /Danh mục ngân hàng VietQR/);
  assert.match(source, /Chưa có trong danh mục — sẽ lưu tên ngân hàng dạng tham chiếu\./);
});

test("HF Catalog Effective Date: ProposeDrawer uses today's catalog (not first_work_date) and keeps current project/recruiter option separately when absent from active catalog", () => {
  const proposalStart = source.indexOf("function ProposeDrawer(");
  const proposalEnd = source.indexOf("/** Tai Blob", proposalStart);
  assert.ok(proposalStart >= 0 && proposalEnd > proposalStart);
  const drawerSource = source.slice(proposalStart, proposalEnd);

  // Uses today's catalog aligned with backend direct_entry_authorization_date()
  assert.match(drawerSource, /const today = hcmTodayDate\(\);/);
  assert.match(drawerSource, /const catalog = catalogFor\(today\);/);
  assert.doesNotMatch(drawerSource, /entryCatalog|entryCatalogDate/);
  assert.doesNotMatch(drawerSource, /catalogFor\([^)]*first_work_date/);

  const ensureCalls = [...drawerSource.matchAll(/ensureCatalog\(([^)]*)\)/g)].map((m) => m[1].trim());
  assert.deepEqual(ensureCalls, ["today"]);

  // Current project/recruiter options are built from baseline?.projectId / baseline?.recruiterId
  assert.match(drawerSource, /buildWorkerEditProjectOptions\(\{\s*catalogProjects: catalog\?\.projects,\s*currentProjectId: baseline\?\.projectId \?\? entryForm\.project_id,/);
  assert.match(drawerSource, /buildWorkerEditRecruiterOptions\(\{\s*catalogRecruiters: catalog\?\.recruiters,\s*currentRecruiterId: baseline\?\.recruiterId \?\? entryForm\.recruiter_id,/);
});

test("T1A: WorkerOperations renders 0-usable-tab state without probing RPCs and refreshes permissions via /api/direct-entry/session on 403", () => {
  assert.match(source, /data-testid="worker-no-usable-tabs"/);
  assert.match(source, /\{WORKER_NO_USABLE_TAB_MESSAGE\}/);
  assert.match(source, /if \(activePageTab !== "workers" \|\| tab === null \|\| !tabs\.includes\(tab\)\) return;/);
  assert.match(source, /activePageTab !== "workers" \|\|\s*tab === null \|\|\s*tab === "uploader" \|\|\s*!mayReadCatalog \|\|\s*filterCatalog !== undefined/);
  assert.match(source, /fetch\(API \+ "\/session"/);
  assert.match(source, /parseSessionWorkerPermissionsResponse\(/);
  assert.match(source, /reconcileWorkerOperationsPermissions\(/);
  assert.match(source, /void syncSessionPermissions\(scope, outcome\.message\)/);
  assert.match(source, /void syncSessionPermissions\("uploader", outcome\.message\)/);
  assert.match(page, /canReadWorkerDirectoryCatalog\(projection\)/);
  assert.match(page, /canReadCatalog=\{canReadCatalog\}/);
  assert.match(page, /canManageWorkerReviewHolds\(projection\)/);
  assert.match(page, /canManageReviewHolds=\{canManageReviewHolds\}/);
  assert.match(page, /initialPageTab=\{deepLink\.initialPageTab\}/);
  assert.match(page, /initialIntakeConfirmationStatus=\{deepLink\.initialIntakeConfirmationStatus\}/);
});

test("T1A Hotfix Issue #2: WorkerTable RowActionCluster omits read-only explanation text while preserving server-gated action buttons", () => {
  const tableStart = source.indexOf("function WorkerTable(");
  const tableEnd = source.indexOf("const DIRECT_EDIT_FILE_KINDS", tableStart);
  assert.ok(tableStart >= 0 && tableEnd > tableStart);
  const tableSource = source.slice(tableStart, tableEnd);

  assert.match(tableSource, /Xem chi tiết/);
  assert.match(tableSource, /\{!canDirectEdit && cta\.show \? \(/);
  assert.match(tableSource, /Đề xuất thay đổi/);
  assert.match(tableSource, /\{canDirectEdit \? \(/);
  assert.match(tableSource, /Sửa (?:trực tiếp|thông tin)/);
  assert.doesNotMatch(
    tableSource,
    /cta\.message/,
    "RowActionCluster in WorkerTable must not render the read-only explanation text",
  );
});

test("T1A UI Polish Task 4: WorkerTable status cell removes bank account summary line while keeping StatusBadge and detail/drawer bank sections intact", () => {
  const tableStart = source.indexOf("function WorkerTable(");
  const tableEnd = source.indexOf("const DIRECT_EDIT_FILE_KINDS", tableStart);
  assert.ok(tableStart >= 0 && tableEnd > tableStart);
  const tableSource = source.slice(tableStart, tableEnd);

  assert.doesNotMatch(tableSource, /bankAccountSummary/);
  assert.doesNotMatch(tableSource, /BANK_ACCOUNT_SECTION_LABEL/);
  assert.doesNotMatch(tableSource, /const bank\s*=/);
  assert.doesNotMatch(source, /\bbankAccountSummary\b/);

  // Status badge renders a clean 2-pill vertical stack inside .statusBadgeGroup (Item 3)
  assert.match(
    tableSource,
    /<td className=\{DATA_TABLE_TD_CLASS\} data-label="Trạng thái">\s*<div className=\{styles\.statusBadgeGroup\} data-testid="worker-row-status-group">[\s\S]*?<StatusBadge tone=\{statusTone\} dot className="whitespace-nowrap w-fit">\s*\{workerStatusLabel\(row\.employment_status\)\}\s*<\/StatusBadge>[\s\S]*?intakeConfirmationStatusUiLabel\("CONFIRMED"\)[\s\S]*?intakeConfirmationStatusUiLabel\("PENDING"\)/,
  );
  assert.doesNotMatch(tableSource, /isActivePendingConfirmation|workerEpisodeWorkStatusLabel|!whitespace-normal !h-auto/);

  // Bank section in drawer (#worker-bank-fields) and worker detail dialog remain intact
  assert.match(source, /id="worker-bank-fields"[^>]*>\{BANK_ACCOUNT_SECTION_LABEL\}<\/h3>/);
  assert.match(workerDetailDialog, /bankAccountSummary\(row\.payment\)/);
  assert.match(workerDetailDialog, /id="worker-detail-payment">Thanh toán<\/h3>/);
});

test("Phase 5.3: bidirectional URL sync, focused entry highlight, flex-wrap confirmation badges, direct Cho nghỉ, root search & review holds (self-withdraw removed)", () => {
  const cssSource = readFileSync(new URL("./worker-operations.module.css", import.meta.url), "utf8");

  // Bidirectional URL query sync (no raw CCCD in URL)
  assert.match(source, /readWorkerDirectoryQueryFromSearch\(window\.location\.search\)/);
  assert.match(source, /buildWorkerDirectoryUrlSearch\(\{/);
  assert.match(source, /window\.history\.replaceState\(window\.history\.state \?\? null, "", nextRelativeUrl\)/);
  assert.match(source, /window\.addEventListener\("popstate", applyFromLocation\)/);
  assert.match(source, /data-testid="worker-filter-intake-confirmation"/);
  assert.match(source, /intake_confirmation_status=/);

  // Focused entry highlight + reset chip
  assert.match(source, /data-testid="worker-entry-focus-banner"/);
  assert.match(source, /data-testid="worker-clear-entry-focus"/);
  assert.match(source, /Bỏ lọc đợt cụ thể/);
  assert.match(source, /data-focused-entry=\{isFocused \? "true" : undefined\}/);

  // Vertical 1-column status badge stack + worker_code alongside employee_code ("Mã đợt")
  assert.match(cssSource, /\.statusBadgeGroup\s*\{[\s\S]*display:\s*inline-flex;[\s\S]*flex-direction:\s*column;[\s\S]*align-items:\s*flex-start;[\s\S]*gap:\s*0\.25rem;/);
  assert.match(source, /data-testid="worker-row-worker-code"/);
  assert.match(source, /Mã đợt:/);
  assert.doesNotMatch(source, /Mã đợt cũ/);
  assert.match(source, /data-label=\{row\.worker_code \? "Mã NLĐ" : "Mã đợt"\}/);
  assert.match(source, /title="Mã đợt"/);
  assert.match(source, /Tìm theo tên NLĐ, tên\/CCCD người cho mượn, mã NLD-\/hrp-, SĐT hoặc CCCD\.\.\./);

  // Compact THAO TÁC (Item 2 removed offboard/reopen/already-off row buttons & dead dialogs; keeps cancel-pending + attach)
  assert.doesNotMatch(source, /data-testid="worker-row-offboard-btn"/);
  assert.doesNotMatch(source, /data-testid="worker-row-reopen-btn"/);
  assert.doesNotMatch(source, /data-testid="worker-row-already-off"/);
  assert.doesNotMatch(source, /function DirectOffboardDialog/);
  assert.doesNotMatch(source, /function DirectReopenDialog/);
  assert.match(source, /data-testid="worker-row-cancel-pending-btn"/);
  assert.doesNotMatch(source, /worker-row-self-withdraw-btn/);
  assert.doesNotMatch(source, /duplicate-cccd-report\/self-withdraw/);
  assert.match(source, /data-testid="worker-row-attach-project-link"/);
  assert.match(source, /href=\{`\/direct-entry\?worker_id=\$\{encodeURIComponent\(row\.worker_id\)\}`\}/);

  // Root profile / 0-episode search panel + Review Holds panel inside peer tabs
  assert.match(source, /data-testid="root-profile-search-panel"/);
  assert.match(source, /\/worker-profiles\/search/);
  assert.match(source, /WORKER_NO_PROJECT_LABEL/);
  assert.match(source, /<WorkerReviewHoldsPanel[\s\S]{0,120}embeddedInTab/);
});

test("Phase 5.3: display-labels helpers render Vietnamese intake confirmation, 0-episode, inherited-doc and review-hold labels", async () => {
  const labels = await import("../../lib/direct-entry/display-labels.ts");
  assert.equal(labels.workerEpisodeWorkStatusLabel("ON", "PENDING"), "Đang làm · Chờ xác nhận");
  assert.equal(labels.workerEpisodeWorkStatusLabel("ON", "CONFIRMED"), "Đang làm");
  assert.equal(labels.workerEpisodeWorkStatusLabel("OFF", "CONFIRMED"), "Đã nghỉ");
  assert.equal(labels.intakeConfirmationStatusUiLabel("PENDING"), "Chờ xác nhận");
  assert.equal(labels.intakeConfirmationStatusUiLabel("CONFIRMED"), "Đã xác nhận");
  assert.equal(labels.intakeConfirmationStatusUiLabel(null), "");
  assert.equal(labels.WORKER_NO_PROJECT_LABEL, "Chưa vào dự án");
  assert.equal(labels.WORKER_INHERITED_DOCUMENT_LABEL, "Dùng từ hồ sơ gốc");
  assert.equal(labels.WORKER_EPISODE_CONTRACT_LABEL, "Theo đợt làm việc này");
  assert.equal(labels.reviewHoldReasonUiLabel("NEEDS_RECONCILIATION"), "Cần đối chiếu hồ sơ");
  assert.equal(
    labels.reviewHoldReasonUiLabel("AMBIGUOUS_MULTI_SOURCE_TRANSFER"),
    "Chuyển dự án từ nhiều đợt đang làm",
  );
  assert.equal(
    labels.reviewHoldReasonUiLabel("SOURCE_ENTRY_VOIDED"),
    "Đợt nguồn đã hủy — cần quyết định",
  );
});

test("Phase 5.3: bidirectional URL sync & root profile search payload helpers preserve deep-links and keep raw CCCD out of URLs", async () => {
  const Module = (await import("node:module")).default;
  const path = (await import("node:path")).default;
  const ts = (await import("typescript")).default;
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const origLoad = Module._load;
  const origTs = Module._extensions[".ts"];
  const origTsx = Module._extensions[".tsx"];
  const proxyStub = new Proxy({}, { get: (_, prop) => (prop === "__esModule" ? true : () => null) });

  try {
    Module._load = function patchedLoad(request, parent, isMain) {
      if (
        request === "react" ||
        request === "react/jsx-runtime" ||
        request === "next/link" ||
        request === "radix-ui" ||
        request.endsWith(".css") ||
        request.startsWith("@/components/")
      ) {
        return proxyStub;
      }
      if (request.startsWith("@/")) {
        return origLoad.call(this, path.join(repoRoot, "src", request.slice(2)), parent, isMain);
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
      readWorkerDirectoryQueryFromSearch,
      buildWorkerDirectoryUrlSearch,
      buildRootProfileSearchPayload,
    } = Module.createRequire(path.join(repoRoot, "package.json"))(
      "./src/components/direct-entry/worker-operations.tsx",
    );

    const entryId = "11111111-1111-4111-8111-111111111111";
    const workerId = "22222222-2222-4222-8222-222222222222";
    const parsed = readWorkerDirectoryQueryFromSearch(
      `?scope=managed&project_id=PRJ_A&entry_id=${entryId}&worker_id=${workerId}&intake_confirmation_status=PENDING&tab=review-holds`,
    );
    assert.equal(parsed.scope, "managed");
    assert.equal(parsed.projectId, "PRJ_A");
    assert.equal(parsed.entryId, entryId);
    assert.equal(parsed.workerId, workerId);
    assert.equal(parsed.intakeConfirmationStatus, "PENDING");
    assert.equal(parsed.tab, "review-holds");

    // Reject raw 12-digit CCCD smuggled into project_id
    const rejectedCccd = readWorkerDirectoryQueryFromSearch("?scope=managed&project_id=001234567890");
    assert.equal(rejectedCccd.projectId, undefined);

    const rebuilt = buildWorkerDirectoryUrlSearch({
      tab: "managed",
      projectId: "PRJ_A",
      entryId,
      workerId: "",
      intakeConfirmationStatus: "PENDING",
      keepReviewHoldsTab: false,
    });
    assert.equal(
      rebuilt,
      `scope=managed&project_id=PRJ_A&entry_id=${entryId}&intake_confirmation_status=PENDING`,
    );

    const parsedDates = readWorkerDirectoryQueryFromSearch(
      "?scope=all&first_work_date_from=2026-12-05&first_work_date_to=2026-12-05",
    );
    assert.equal(parsedDates.firstWorkDateFrom, "2026-12-05");
    assert.equal(parsedDates.firstWorkDateTo, "2026-12-05");
    assert.equal(parsedDates.hasDirectoryParams, true);

    const rejectedInvalidDates = readWorkerDirectoryQueryFromSearch(
      "?scope=all&first_work_date_from=2026-02-31&first_work_date_to=31/02/2026",
    );
    assert.equal(rejectedInvalidDates.firstWorkDateFrom, undefined);
    assert.equal(rejectedInvalidDates.firstWorkDateTo, undefined);

    assert.equal(
      buildWorkerDirectoryUrlSearch({
        tab: "all",
        projectId: "",
        entryId: "",
        workerId: "",
        intakeConfirmationStatus: "",
        firstWorkDateFrom: "2026-12-05",
        firstWorkDateTo: "2026-12-05",
      }),
      "scope=all&first_work_date_from=2026-12-05&first_work_date_to=2026-12-05",
    );
    assert.equal(
      buildWorkerDirectoryUrlSearch({
        tab: "all",
        projectId: "",
        entryId: "",
        workerId: "",
        intakeConfirmationStatus: "",
        firstWorkDateFrom: "2026-12-10",
        firstWorkDateTo: "2026-12-05",
      }),
      "scope=all",
    );

    // Root profile search routes leading-zero CCCD strictly to POST JSON body
    assert.deepEqual(buildRootProfileSearchPayload("001234567890"), {
      national_id: "001234567890",
      page_size: 25,
      offset: 0,
    });
    assert.deepEqual(buildRootProfileSearchPayload("NLD-0000123"), {
      code: "NLD-0000123",
      page_size: 25,
      offset: 0,
    });
    assert.deepEqual(buildRootProfileSearchPayload("hrp-2026-000123"), {
      code: "hrp-2026-000123",
      page_size: 25,
      offset: 0,
    });
    assert.deepEqual(buildRootProfileSearchPayload("Nguyễn Văn A"), {
      query: "Nguyễn Văn A",
      page_size: 25,
      offset: 0,
    });
  } finally {
    Module._load = origLoad;
    Module._extensions[".ts"] = origTs;
    Module._extensions[".tsx"] = origTsx;
  }
});

test("Phase 5.3 regressions: popstate clears deep-link filters, self-withdraw UI stays absent, and DirectOffboardDialog caps reason at 1000 chars", async () => {
  const Module = (await import("node:module")).default;
  const path = (await import("node:path")).default;
  const ts = (await import("typescript")).default;
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const origLoad = Module._load;
  const origTs = Module._extensions[".ts"];
  const origTsx = Module._extensions[".tsx"];
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;

  let activeInst = null;
  let idSeq = 0;
  function equalDeps(prev, next) {
    return (
      Array.isArray(prev) &&
      Array.isArray(next) &&
      prev.length === next.length &&
      prev.every((v, i) => Object.is(v, next[i]))
    );
  }
  const reactShim = {
    __esModule: true,
    Fragment: "Fragment",
    useId() {
      const inst = activeInst;
      const idx = inst.cursor++;
      if (!inst.slots[idx]) inst.slots[idx] = { id: `uid-${++idSeq}` };
      return inst.slots[idx].id;
    },
    useState(initial) {
      const inst = activeInst;
      const idx = inst.cursor++;
      if (!inst.slots[idx]) {
        inst.slots[idx] = { value: typeof initial === "function" ? initial() : initial };
      }
      const slot = inst.slots[idx];
      const setter = (next) => {
        if (inst.unmounted) return;
        const computed = typeof next === "function" ? next(slot.value) : next;
        if (!Object.is(computed, slot.value)) {
          slot.value = computed;
          inst.dirty = true;
        }
      };
      return [slot.value, setter];
    },
    useRef(initial) {
      const inst = activeInst;
      const idx = inst.cursor++;
      if (!inst.slots[idx]) inst.slots[idx] = { current: initial };
      return inst.slots[idx];
    },
    useMemo(factory, deps) {
      const inst = activeInst;
      const idx = inst.cursor++;
      const slot = inst.slots[idx];
      if (!slot || deps === undefined || !equalDeps(slot.deps, deps)) {
        const value = factory();
        inst.slots[idx] = { deps, value };
        return value;
      }
      return slot.value;
    },
    useCallback(fn, deps) {
      return reactShim.useMemo(() => fn, deps);
    },
    useEffect(effect, deps) {
      const inst = activeInst;
      const idx = inst.cursor++;
      const prev = inst.slots[idx];
      if (!prev || deps === undefined || !equalDeps(prev.deps, deps)) {
        const slot = { deps, cleanup: prev?.cleanup ?? null, setupFn: effect, registered: false };
        inst.slots[idx] = slot;
        inst.pendingEffects.push(() => {
          if (typeof slot.cleanup === "function") {
            const fn = slot.cleanup;
            slot.cleanup = null;
            fn();
          }
          if (inst.unmounted) return;
          const cleanup = slot.setupFn();
          slot.cleanup = typeof cleanup === "function" ? cleanup : null;
          if (!slot.registered) {
            slot.registered = true;
            inst.cleanups.add(() => {
              if (typeof slot.cleanup === "function") {
                const fn = slot.cleanup;
                slot.cleanup = null;
                fn();
              }
            });
          }
        });
      } else {
        prev.setupFn = effect;
      }
    },
  };
  function jsx(type, props, key) {
    return { type, props: props ?? {}, key: key ?? null };
  }
  function makeStub(label) {
    const fn = () => null;
    fn.__stubName = label;
    return fn;
  }
  const ReviewHoldsStub = makeStub("WorkerReviewHoldsPanel");
  const LinkStub = makeStub("Link");
  const DialogStub = {
    Root: ({ open, children }) => (open ? jsx("div", { "data-dialog": "root", children }) : null),
    Portal: ({ children }) => jsx("div", { children }),
    Overlay: () => null,
    Content: ({ children, ...rest }) => jsx("div", { ...rest, children }),
    Title: ({ children }) => jsx("h2", { children }),
    Description: ({ children }) => jsx("p", { children }),
  };

  function collectNodes(node, out = []) {
    if (node == null || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const item of node) collectNodes(item, out);
      return out;
    }
    if ("type" in node) {
      out.push(node);
      if (typeof node.type === "function" && !node.type.__stubName) {
        try {
          const rendered = node.type(node.props ?? {});
          collectNodes(rendered, out);
        } catch {
          // stateful child components (e.g. dialogs using hooks) are inspected separately
        }
      } else {
        for (const value of Object.values(node.props ?? {})) {
          if (value && typeof value === "object") collectNodes(value, out);
        }
      }
    }
    return out;
  }

  const ENTRY_1 = "11111111-1111-4111-8111-111111111111";
  const ENTRY_2 = "22222222-2222-4222-8222-222222222222";
  const ENTRY_3 = "55555555-5555-4555-8555-555555555555";
  const WORKER_1 = "33333333-3333-4333-8333-333333333333";
  const RECRUITER_1 = "44444444-4444-4444-8444-444444444444";

  const makeRow = (overrides = {}) => ({
    entry_id: ENTRY_1,
    entry_version: 2,
    submission_state: "SUBMITTED",
    worker_id: WORKER_1,
    worker_code: "NLD-0000101",
    employee_code: "hrp-2026-000101",
    display_name: "Nguyễn Văn A",
    project_id: "PRJ_A",
    project_display: "Dự án A",
    provider_type: "hrp",
    recruiter_id: RECRUITER_1,
    recruiter_display: "Tuyển dụng A",
    first_work_date: "2026-12-01",
    employment_status: "ON",
    labor_type: "TEMPORARY",
    labor_type_display: "Thời vụ",
    intake_confirmation_status: "PENDING",
    intake_confirmed_at: null,
    transfer_source_entry_id: null,
    is_project_manager: true,
    payment: null,
    pending_request: null,
    last_decision: null,
    allowed_actions: {
      view: true,
      view_pii: true,
      view_payment: true,
      propose_change: false,
      propose_change_code: null,
      direct_edit: true,
    },
    ...overrides,
  });

  const popListeners = new Set();
  const replaceStateCalls = [];
  const fakeWindow = {
    location: {
      pathname: "/direct-entry/workers",
      search: `?scope=managed&project_id=PRJ_A&entry_id=${ENTRY_1}&worker_id=${WORKER_1}&intake_confirmation_status=PENDING`,
    },
    history: {
      pushState(_state, _title, url) {
        const parsed = new URL(String(url), "https://app.example");
        fakeWindow.location.pathname = parsed.pathname;
        fakeWindow.location.search = parsed.search;
      },
      replaceState(_state, _title, url) {
        replaceStateCalls.push(String(url));
        const parsed = new URL(String(url), "https://app.example");
        fakeWindow.location.pathname = parsed.pathname;
        fakeWindow.location.search = parsed.search;
      },
    },
    addEventListener(type, fn) {
      if (type === "popstate") popListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "popstate") popListeners.delete(fn);
    },
    dispatchEvent(event) {
      if (event.type === "popstate") {
        for (const fn of [...popListeners]) fn(event);
      }
      return true;
    },
  };

  const workerListRows = [
    makeRow({ entry_id: ENTRY_1, can_self_withdraw: false }),
    makeRow({ entry_id: ENTRY_2, employee_code: "hrp-2026-000102", can_self_withdraw: true }),
    makeRow({ entry_id: ENTRY_3, employee_code: "hrp-2026-000103" }),
  ];
  const fetchedUrls = [];
  const workerOpsPath = path.join(repoRoot, "src", "components", "direct-entry", "worker-operations.tsx");
  const req = Module.createRequire(path.join(repoRoot, "package.json"));
  delete req.cache[workerOpsPath];

  let mountedInst = null;
  try {
    globalThis.window = fakeWindow;
    globalThis.fetch = async (url) => {
      const urlStr = String(url);
      fetchedUrls.push(urlStr);
      if (urlStr.startsWith("/api/direct-entry/workers?")) {
        return Response.json(
          {
            ok: true,
            items: workerListRows,
            scope: "managed",
            page_size: 25,
            has_more: false,
            next_cursor: null,
            authorization_date: "2026-12-06",
            summary: {
              total_workers: workerListRows.length,
              project_count: 1,
              recruiter_count: 1,
            },
          },
          { status: 200 },
        );
      }
      if (urlStr.includes("/api/direct-entry/entries/") && urlStr.endsWith("/detail")) {
        return Response.json(
          {
            ok: true,
            detail: {
              entry_id: ENTRY_1,
              entry_version: 2,
              can_self_withdraw: true,
            },
          },
          { status: 200 },
        );
      }
      return Response.json({ ok: true }, { status: 200 });
    };

    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === "react") return reactShim;
      if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (request === "next/link") return { __esModule: true, default: LinkStub };
      if (request === "radix-ui") return { __esModule: true, Dialog: DialogStub };
      if (request.endsWith(".css")) return new Proxy({}, { get: (_, p) => String(p) });
      if (request === "@/components/direct-entry/worker-review-holds-panel") {
        return { __esModule: true, WorkerReviewHoldsPanel: ReviewHoldsStub };
      }
      if (request === "@/components/ui/notify-provider") {
        const noop = () => {};
        return {
          __esModule: true,
          useNotify: () => ({ success: noop, error: noop, warning: noop, info: noop }),
        };
      }
      if (request === "@/components/ui/button") {
        return { __esModule: true, buttonClasses: () => "btn" };
      }
      if (request === "lucide-react") {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              return makeStub(String(prop));
            },
          },
        );
      }
      if (request === "@/components/ui/badge") {
        return {
          __esModule: true,
          StatusBadge: makeStub("StatusBadge"),
          submissionStateBadgeProps: () => ({ tone: "neutral", label: "" }),
        };
      }
      if (request === "@/components/ui/data-table") {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              if (typeof prop === "string" && prop.startsWith("DATA_TABLE_")) return prop;
              return ({ children }) => jsx("div", { children });
            },
          },
        );
      }
      if (request === "@/components/app-shell/transfer-notifications-control") {
        return {
          __esModule: true,
          WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT: "worker-transfer-notifications-changed",
        };
      }
      if (request === "@/lib/direct-entry/worker-detail-projection") {
        return {
          __esModule: true,
          fetchWorkerDetail: async () => ({ canSelfWithdraw: true }),
        };
      }
      if (request.startsWith("@/components/")) {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              if (prop === "WORKER_LOCKED_NATIONAL_ID_HINT") return "locked";
              return makeStub(String(prop));
            },
          },
        );
      }
      if (request.startsWith("@/")) {
        return origLoad.call(this, path.join(repoRoot, "src", request.slice(2)), parent, isMain);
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

    const { WorkerOperations } = req("./src/components/direct-entry/worker-operations.tsx");
    const inst = {
      slots: [],
      cursor: 0,
      dirty: true,
      unmounted: false,
      pendingEffects: [],
      cleanups: new Set(),
      tree: null,
    };
    mountedInst = inst;
    const render = () => {
      inst.cursor = 0;
      inst.dirty = false;
      activeInst = inst;
      try {
        inst.tree = WorkerOperations({
          allowedTabs: ["managed", "recruited"],
          canReadCatalog: false,
          canManageReviewHolds: true,
          initialScope: "managed",
          initialProjectId: "PRJ_A",
          initialEntryId: ENTRY_1,
          initialWorkerId: WORKER_1,
          initialIntakeConfirmationStatus: "PENDING",
        });
      } finally {
        activeInst = null;
      }
    };
    const flush = async () => {
      for (let i = 0; i < 6; i += 1) {
        let guard = 0;
        while (!inst.unmounted && guard++ < 30) {
          if (inst.dirty) render();
          const effects = inst.pendingEffects.splice(0);
          if (effects.length === 0) break;
          for (const eff of effects) eff();
        }
        if (inst.dirty && !inst.unmounted) render();
        await new Promise((resolve) => setImmediate(resolve));
      }
    };

    await flush();

    // Verify initial deep-link loaded with all filters on Danh sách NLĐ
    const initialWorkerFetch = fetchedUrls.filter((u) => u.startsWith("/api/direct-entry/workers?")).at(-1);
    assert.ok(initialWorkerFetch);
    const initialParams = new URL(`https://app.example${initialWorkerFetch}`).searchParams;
    assert.equal(initialParams.get("scope"), "managed");
    assert.equal(initialParams.get("project_id"), "PRJ_A");
    assert.equal(initialParams.get("entry_id"), ENTRY_1);
    assert.equal(initialParams.get("worker_id"), WORKER_1);
    assert.equal(initialParams.get("intake_confirmation_status"), "PENDING");

    // Reviewholds panel is NOT mounted while on workers tab
    assert.equal(collectNodes(inst.tree).find((n) => n.type === ReviewHoldsStub), undefined);

    // Even when server payload includes can_self_withdraw: true (Mobile Lock #614 compat), Web UI never renders Rút trùng
    const selfWithdrawBtns = collectNodes(inst.tree).filter(
      (n) => n.props?.["data-testid"] === "worker-row-self-withdraw-btn",
    );
    assert.equal(selfWithdrawBtns.length, 0);

    // P1 #3: Simulate Browser Back to unfiltered `/direct-entry/workers?scope=managed`
    fetchedUrls.length = 0;
    replaceStateCalls.length = 0;
    fakeWindow.location.search = "?scope=managed";
    fakeWindow.dispatchEvent({ type: "popstate" });
    await flush();

    // Must NOT rewrite stale deep-link query params back onto the Back URL
    assert.equal(replaceStateCalls.length, 0);
    assert.equal(fakeWindow.location.search, "?scope=managed");

    // Subsequent fetch must have cleared project_id, entry_id, worker_id, intake_confirmation_status
    const afterBackFetch = fetchedUrls.filter((u) => u.startsWith("/api/direct-entry/workers?")).at(-1);
    assert.ok(afterBackFetch);
    const afterBackParams = new URL(`https://app.example${afterBackFetch}`).searchParams;
    assert.equal(afterBackParams.get("scope"), "managed");
    assert.equal(afterBackParams.get("project_id"), null);
    assert.equal(afterBackParams.get("entry_id"), null);
    assert.equal(afterBackParams.get("worker_id"), null);
    assert.equal(afterBackParams.get("intake_confirmation_status"), null);

    // Simulate Browser Forward to `?tab=review-holds` -> mounts embedded ReviewHoldsStub and preserves deep-link filters
    fetchedUrls.length = 0;
    fakeWindow.location.search = `?scope=managed&project_id=PRJ_A&entry_id=${ENTRY_3}&tab=review-holds`;
    fakeWindow.dispatchEvent({ type: "popstate" });
    await flush();
    const holdsAfterForward = collectNodes(inst.tree).find((n) => n.type === ReviewHoldsStub);
    assert.ok(holdsAfterForward);
    assert.equal(holdsAfterForward.props.embeddedInTab, true);

    // Pop back to `workers` tab with entry_id=ENTRY_3 -> self-withdraw button remains absent
    fakeWindow.location.search = `?scope=managed&project_id=PRJ_A&entry_id=${ENTRY_3}`;
    fakeWindow.dispatchEvent({ type: "popstate" });
    await flush();
    const afterForwardFetch = fetchedUrls.filter((u) => u.startsWith("/api/direct-entry/workers?")).at(-1);
    assert.ok(afterForwardFetch);
    const afterForwardParams = new URL(`https://app.example${afterForwardFetch}`).searchParams;
    assert.equal(afterForwardParams.get("project_id"), "PRJ_A");
    assert.equal(afterForwardParams.get("entry_id"), ENTRY_3);
    assert.equal(collectNodes(inst.tree).find((n) => n.type === ReviewHoldsStub), undefined);
    const selfWithdrawBtnsAfterEntry3 = collectNodes(inst.tree).filter(
      (n) => n.props?.["data-testid"] === "worker-row-self-withdraw-btn",
    );
    assert.equal(selfWithdrawBtnsAfterEntry3.length, 0);

    // Item 2: dead DirectOffboardDialog & DirectReopenDialog are removed
    assert.doesNotMatch(source, /DirectOffboardDialog|DirectReopenDialog/);
  } finally {
    if (mountedInst) {
      mountedInst.unmounted = true;
      for (const cleanup of [...mountedInst.cleanups]) cleanup();
    }
    delete req.cache[workerOpsPath];
    Module._load = origLoad;
    Module._extensions[".ts"] = origTs;
    Module._extensions[".tsx"] = origTsx;
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test("PR87 Fix #3: main workers search resolves CCCD strictly via POST JSON body and never puts CCCD into GET or history URLs", async () => {
  const Module = (await import("node:module")).default;
  const path = (await import("node:path")).default;
  const ts = (await import("typescript")).default;
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const origLoad = Module._load;
  const origTs = Module._extensions[".ts"];
  const origTsx = Module._extensions[".tsx"];
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;

  let activeInst = null;
  const equalDeps = (a, b) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const reactShim = {
    __esModule: true,
    Fragment: "Fragment",
    createContext(defaultValue) {
      return { Provider: ({ children }) => children, _currentValue: defaultValue };
    },
    useContext(ctx) {
      return ctx?._currentValue;
    },
    useState(initial) {
      const inst = activeInst;
      const i = inst.cursor++;
      if (!inst.slots[i]) inst.slots[i] = { value: typeof initial === "function" ? initial() : initial };
      const slot = inst.slots[i];
      return [
        slot.value,
        (next) => {
          if (inst.unmounted) return;
          const v = typeof next === "function" ? next(slot.value) : next;
          if (!Object.is(v, slot.value)) {
            slot.value = v;
            inst.dirty = true;
          }
        },
      ];
    },
    useRef(initial) {
      const inst = activeInst;
      const i = inst.cursor++;
      if (!inst.slots[i]) inst.slots[i] = { current: initial };
      return inst.slots[i];
    },
    useMemo(fn, deps) {
      const inst = activeInst;
      const i = inst.cursor++;
      const slot = inst.slots[i];
      if (!slot || deps === undefined || !equalDeps(slot.deps, deps)) {
        const value = fn();
        inst.slots[i] = { deps, value };
        return value;
      }
      return slot.value;
    },
    useCallback(fn, deps) {
      const inst = activeInst;
      const i = inst.cursor++;
      const slot = inst.slots[i];
      if (!slot || deps === undefined || !equalDeps(slot.deps, deps)) {
        inst.slots[i] = { deps, value: fn };
        return fn;
      }
      return slot.value;
    },
    useEffect(effect, deps) {
      const inst = activeInst;
      const i = inst.cursor++;
      const prev = inst.slots[i];
      if (!prev || deps === undefined || !equalDeps(prev.deps, deps)) {
        const slot = { deps, cleanup: prev?.cleanup ?? null, setupFn: effect, registered: false };
        inst.slots[i] = slot;
        inst.pendingEffects.push(() => {
          if (typeof slot.cleanup === "function") {
            const fn = slot.cleanup;
            slot.cleanup = null;
            fn();
          }
          if (inst.unmounted) return;
          const cleanup = slot.setupFn();
          slot.cleanup = typeof cleanup === "function" ? cleanup : null;
          if (!slot.registered) {
            slot.registered = true;
            inst.cleanups.add(() => {
              if (typeof slot.cleanup === "function") {
                const fn = slot.cleanup;
                slot.cleanup = null;
                fn();
              }
            });
          }
        });
      } else {
        prev.setupFn = effect;
      }
    },
    useId() {
      return reactShim.useRef(`cccd-id-${activeInst.cursor}`).current;
    },
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key: key ?? null });
  const makeStub = (name) => {
    const fn = ({ children }) => jsx("div", { children });
    Object.defineProperty(fn, "name", { value: name });
    return fn;
  };
  const LinkStub = ({ href, children, ...rest }) => jsx("a", { href, ...rest, children });
  const DialogStub = new Proxy({}, { get: (_, p) => (p === "__esModule" ? true : makeStub(String(p))) });
  const collectNodes = (node, out = []) => {
    if (node == null || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const item of node) collectNodes(item, out);
      return out;
    }
    if ("type" in node) {
      out.push(node);
      if (typeof node.type === "function") {
        try {
          collectNodes(node.type(node.props ?? {}), out);
        } catch {
          // ignore stateful child components
        }
      } else {
        for (const value of Object.values(node.props ?? {})) {
          if (value && typeof value === "object") collectNodes(value, out);
        }
      }
    }
    return out;
  };
  const textOf = (node) => {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textOf).join("");
    if (typeof node === "object" && "props" in node) return textOf(node.props?.children);
    return "";
  };

  const WORKER_1 = "33333333-3333-4333-8333-333333333333";
  const WORKER_2 = "66666666-6666-4666-8666-666666666666";
  const CCCD_12 = "001234567890";
  const replaceStateCalls = [];
  const fakeWindow = {
    location: { pathname: "/direct-entry/workers", search: "?scope=managed" },
    history: {
      replaceState(_state, _title, url) {
        replaceStateCalls.push(String(url));
        const parsed = new URL(String(url), "https://app.example");
        fakeWindow.location.pathname = parsed.pathname;
        fakeWindow.location.search = parsed.search;
      },
    },
    addEventListener() {},
    removeEventListener() {},
  };

  let postSearchHandler = async () => Response.json({ ok: true, items: [], total: 0, page_size: 25, offset: 0 });
  const requests = [];
  const workerOpsPath = path.join(repoRoot, "src", "components", "direct-entry", "worker-operations.tsx");
  const req = Module.createRequire(path.join(repoRoot, "package.json"));
  delete req.cache[workerOpsPath];

  let mountedInst = null;
  try {
    globalThis.window = fakeWindow;
    globalThis.fetch = async (url, init) => {
      const urlStr = String(url);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      requests.push({ url: urlStr, method, body });
      if (urlStr === "/api/direct-entry/worker-profiles/search" && method === "POST") {
        return postSearchHandler(body);
      }
      if (urlStr.startsWith("/api/direct-entry/workers?")) {
        return Response.json(
          {
            ok: true,
            items: [],
            scope: "managed",
            page_size: 25,
            has_more: false,
            next_cursor: null,
            authorization_date: "2026-12-06",
            summary: { total_workers: 0, project_count: 0, recruiter_count: 0 },
          },
          { status: 200 },
        );
      }
      return Response.json({ ok: true }, { status: 200 });
    };

    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === "react") return reactShim;
      if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (request === "next/link") return { __esModule: true, default: LinkStub };
      if (request === "radix-ui") return { __esModule: true, Dialog: DialogStub };
      if (request.endsWith(".css")) return new Proxy({}, { get: (_, p) => String(p) });
      if (request === "@/components/direct-entry/worker-review-holds-panel") {
        return { __esModule: true, WorkerReviewHoldsPanel: makeStub("WorkerReviewHoldsPanel") };
      }
      if (request === "@/components/ui/notify-provider") {
        const noop = () => {};
        return { __esModule: true, useNotify: () => ({ success: noop, error: noop, warning: noop, info: noop }) };
      }
      if (request === "@/components/ui/button") return { __esModule: true, buttonClasses: () => "btn" };
      if (request === "lucide-react") {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              return makeStub(String(prop));
            },
          },
        );
      }
      if (request === "@/components/ui/badge") {
        return {
          __esModule: true,
          StatusBadge: ({ children }) => jsx("span", { children }),
          submissionStateBadgeProps: () => ({ tone: "neutral", label: "" }),
        };
      }
      if (request === "@/components/ui/page-shell") {
        return {
          __esModule: true,
          PageHeader: ({ title, badge, actions }) => jsx("header", { children: [title, badge, actions] }),
        };
      }
      if (request === "@/components/ui/filter-toolbar") {
        return {
          __esModule: true,
          FilterToolbar: ({ children, summary, actions }) => jsx("div", { children: [summary, actions, children] }),
        };
      }
      if (request === "@/components/ui/data-table") {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              if (typeof prop === "string" && prop.startsWith("DATA_TABLE_")) return prop;
              return ({ children }) => jsx("div", { children });
            },
          },
        );
      }
      if (request === "@/components/app-shell/transfer-notifications-control") {
        return { __esModule: true, WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT: "evt" };
      }
      if (request === "@/lib/direct-entry/worker-detail-projection") {
        return { __esModule: true, fetchWorkerDetail: async () => null };
      }
      if (request.startsWith("@/components/")) {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              if (prop === "WORKER_LOCKED_NATIONAL_ID_HINT") return "locked";
              return makeStub(String(prop));
            },
          },
        );
      }
      if (request.startsWith("@/")) {
        return origLoad.call(this, path.join(repoRoot, "src", request.slice(2)), parent, isMain);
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

    const { WorkerOperations } = req("./src/components/direct-entry/worker-operations.tsx");
    const inst = {
      slots: [],
      cursor: 0,
      dirty: true,
      unmounted: false,
      pendingEffects: [],
      cleanups: new Set(),
      tree: null,
    };
    mountedInst = inst;
    const ALLOWED_TABS = ["managed"];
    const render = () => {
      inst.cursor = 0;
      inst.dirty = false;
      activeInst = inst;
      try {
        inst.tree = WorkerOperations({
          allowedTabs: ALLOWED_TABS,
          canReadCatalog: false,
          initialScope: "managed",
        });
      } finally {
        activeInst = null;
      }
    };
    const flush = async () => {
      for (let i = 0; i < 6; i += 1) {
        let guard = 0;
        while (!inst.unmounted && guard++ < 30) {
          if (inst.dirty) render();
          const effects = inst.pendingEffects.splice(0);
          if (effects.length === 0) break;
          for (const eff of effects) eff();
        }
        if (inst.dirty && !inst.unmounted) render();
        await new Promise((resolve) => setImmediate(resolve));
      }
    };
    const findMainSearchInput = () =>
      collectNodes(inst.tree).find(
        (n) => n.type === "input" && n.props?.type === "search" && n.props?.maxLength === 100,
      );

    await flush();

    // 1. Single matched profile (0 episodes) -> POST JSON body -> auto GET ?worker_id=<W1> + "Chưa vào dự án" + attach link
    requests.length = 0;
    postSearchHandler = async () =>
      Response.json({
        ok: true,
        items: [
          {
            worker_id: WORKER_1,
            worker_code: "NLD-0000101",
            display_name: "Nguyễn Văn A",
            national_id: null,
            national_id_masked: "001******890",
            episode_count: 0,
            matched_via: "CCCD",
          },
        ],
        total: 1,
        page_size: 25,
        offset: 0,
      });
    findMainSearchInput().props.onChange({ target: { value: "001 234 567 890" } });
    await flush();

    const post1 = requests.find((r) => r.method === "POST");
    assert.ok(post1);
    assert.equal(post1.url, "/api/direct-entry/worker-profiles/search");
    assert.deepEqual(post1.body, { national_id: CCCD_12, page_size: 25, offset: 0 });
    const get1 = requests.filter((r) => r.method === "GET" && r.url.startsWith("/api/direct-entry/workers?"));
    assert.equal(get1.length, 1);
    assert.equal(new URL(`https://app.example${get1[0].url}`).searchParams.get("worker_id"), WORKER_1);
    assert.equal(new URL(`https://app.example${get1[0].url}`).searchParams.get("search"), null);
    assert.match(textOf(collectNodes(inst.tree).find((n) => n.props?.["data-testid"] === "worker-cccd-search-match")), /Chưa vào dự án/);
    const attachLink = collectNodes(inst.tree).find((n) => n.props?.["data-testid"] === "worker-cccd-search-attach-link");
    assert.ok(attachLink);
    assert.equal(attachLink.props.href, `/direct-entry?worker_id=${WORKER_1}`);

    // 2. Multiple matched profiles -> inline selector, no GET until user selects one
    requests.length = 0;
    postSearchHandler = async () =>
      Response.json({
        ok: true,
        items: [
          {
            worker_id: WORKER_1,
            worker_code: "NLD-0000101",
            display_name: "Nguyễn Văn A",
            national_id: null,
            national_id_masked: "001******890",
            episode_count: 1,
            matched_via: "CCCD",
          },
          {
            worker_id: WORKER_2,
            worker_code: "NLD-0000202",
            display_name: "Nguyễn Văn B",
            national_id: null,
            national_id_masked: "001******891",
            episode_count: 2,
            matched_via: "CCCD",
          },
        ],
        total: 2,
        page_size: 25,
        offset: 0,
      });
    findMainSearchInput().props.onChange({ target: { value: "001234567891" } });
    await flush();
    assert.equal(requests.filter((r) => r.method === "GET").length, 0);
    const selectBtn = collectNodes(inst.tree).find(
      (n) => n.props?.["data-testid"] === `worker-cccd-select-${WORKER_2}`,
    );
    assert.ok(selectBtn);
    selectBtn.props.onClick();
    await flush();
    const getAfterSelect = requests.filter((r) => r.method === "GET" && r.url.startsWith("/api/direct-entry/workers?"));
    assert.equal(getAfterSelect.length, 1);
    assert.equal(new URL(`https://app.example${getAfterSelect[0].url}`).searchParams.get("worker_id"), WORKER_2);

    // 3. 0 profiles match -> empty banner, ZERO GET requests
    requests.length = 0;
    postSearchHandler = async () => Response.json({ ok: true, items: [], total: 0, page_size: 25, offset: 0 });
    findMainSearchInput().props.onChange({ target: { value: "001234567899" } });
    await flush();
    assert.equal(requests.filter((r) => r.method === "GET").length, 0);
    assert.ok(collectNodes(inst.tree).find((n) => n.props?.["data-testid"] === "worker-cccd-search-empty"));

    // 4. 403 permission denied -> forbidden banner, ZERO GET requests
    requests.length = 0;
    postSearchHandler = async () => Response.json({ ok: false, code: "WORKER_IDENTITY_ACCESS_DENIED" }, { status: 403 });
    findMainSearchInput().props.onChange({ target: { value: "001234567888" } });
    await flush();
    assert.equal(requests.filter((r) => r.method === "GET").length, 0);
    assert.ok(collectNodes(inst.tree).find((n) => n.props?.["data-testid"] === "worker-cccd-search-forbidden"));

    // 5. NLD code search uses GET ?search=... AND global profile search POST (for intake actors), never leaking CCCD/phone
    requests.length = 0;
    findMainSearchInput().props.onChange({ target: { value: "NLD-0000101" } });
    await flush();
    const getName = requests.filter((r) => r.method === "GET" && r.url.startsWith("/api/direct-entry/workers?"));
    assert.equal(getName.length, 1);
    assert.equal(new URL(`https://app.example${getName[0].url}`).searchParams.get("search"), "NLD-0000101");
    const postCode = requests.find((r) => r.method === "POST" && r.url === "/api/direct-entry/worker-profiles/search");
    assert.ok(postCode);
    assert.deepEqual(postCode.body, { code: "NLD-0000101", page_size: 25, offset: 0 });

    // 6. 10-digit VN phone search goes strictly via POST JSON body and NEVER into GET or history URLs
    requests.length = 0;
    findMainSearchInput().props.onChange({ target: { value: "0912345678" } });
    await flush();
    const postPhone = requests.find((r) => r.method === "POST" && r.url === "/api/direct-entry/worker-profiles/search");
    assert.ok(postPhone);
    assert.deepEqual(postPhone.body, { query: "0912345678", page_size: 25, offset: 0 });

    // Hard guarantee: NO replaceState call or GET /workers URL ever contained CCCD or raw phone digits
    for (const url of replaceStateCalls) {
      assert.doesNotMatch(url, /0012345678|0912345678/);
    }
  } finally {
    if (mountedInst) {
      mountedInst.unmounted = true;
      for (const cleanup of [...mountedInst.cleanups]) cleanup();
    }
    delete req.cache[workerOpsPath];
    Module._load = origLoad;
    Module._extensions[".ts"] = origTs;
    Module._extensions[".tsx"] = origTsx;
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test("Part 2 + Part 3B: RootProfileSearchPanel filters only_unattached server-side before pagination, renders exact total/paging & active/off status pills, and formats displayed dates as DD/MM/YYYY", async () => {
  const Module = (await import("node:module")).default;
  const path = (await import("node:path")).default;
  const ts = (await import("typescript")).default;
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const origLoad = Module._load;
  const origTs = Module._extensions[".ts"];
  const origTsx = Module._extensions[".tsx"];
  const proxyStub = new Proxy({}, { get: (_, prop) => (prop === "__esModule" ? true : () => null) });

  try {
    Module._load = function patchedLoad(request, parent, isMain) {
      if (
        request === "react" ||
        request === "react/jsx-runtime" ||
        request === "next/link" ||
        request === "radix-ui" ||
        request.endsWith(".css") ||
        request.startsWith("@/components/")
      ) {
        return proxyStub;
      }
      if (request.startsWith("@/")) {
        return origLoad.call(this, path.join(repoRoot, "src", request.slice(2)), parent, isMain);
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

    const { buildRootProfileSearchPayload, parseRootProfileSearchResponse } = Module.createRequire(
      path.join(repoRoot, "package.json"),
    )("./src/components/direct-entry/worker-operations.tsx");

    // Pre-pagination server filter + offset/page_size contract
    assert.deepEqual(
      buildRootProfileSearchPayload("", { onlyUnattached: true, pageSize: 25, offset: 25 }),
      { only_unattached: true, page_size: 25, offset: 25 },
    );
    assert.deepEqual(
      buildRootProfileSearchPayload("Nguyễn Văn A", { onlyUnattached: false, pageSize: 25, offset: 50 }),
      { query: "Nguyễn Văn A", only_unattached: false, page_size: 25, offset: 50 },
    );

    const parsed = parseRootProfileSearchResponse({
      ok: true,
      total: 42,
      page_size: 25,
      offset: 25,
      items: [
        {
          worker_id: "11111111-1111-4111-8111-111111111111",
          worker_code: "NLD-0000101",
          display_name: "Nguyễn Văn A",
          national_id: null,
          national_id_masked: "001******890",
          episode_count: 3,
          active_episode_count: 1,
          off_episode_count: 2,
          matched_via: "LIST",
        },
        {
          worker_id: "22222222-2222-4222-8222-222222222222",
          worker_code: "NLD-0000102",
          display_name: "Trần Thị B",
          national_id: null,
          national_id_masked: "001******891",
          episode_count: 1,
          active_episode_count: 0,
          off_episode_count: 1,
          matched_via: "LIST",
        },
      ],
    });
    assert.ok(parsed);
    assert.equal(parsed.total, 42);
    assert.equal(parsed.offset, 25);
    assert.equal(parsed.page_size, 25);
    assert.equal(parsed.items[0].active_episode_count, 1);
    assert.equal(parsed.items[0].off_episode_count, 2);
    assert.equal(parsed.items[1].active_episode_count, 0);
    assert.equal(parsed.items[1].off_episode_count, 1);

    const parsedWithAccount = parseRootProfileSearchResponse({
      ok: true,
      total: 1,
      page_size: 25,
      offset: 0,
      items: [
        {
          worker_id: "33333333-3333-4333-8333-333333333333",
          worker_code: "NLD-0000103",
          identity_status: "VERIFIED",
          display_name: "Lê Văn R3",
          national_id: "001234567892",
          national_id_masked: "001******892",
          version: 2,
          worker_account_id: null,
          worker_account_linked: false,
          can_reset_worker_password: false,
          worker_account_state: "AVAILABLE",
          episode_count: 0,
          matched_via: "LIST",
        },
      ],
    });
    assert.ok(parsedWithAccount);
    assert.equal(parsedWithAccount.items[0].version, 2);
    assert.equal(parsedWithAccount.items[0].identity_status, "VERIFIED");
    assert.equal(parsedWithAccount.items[0].worker_account_state, "AVAILABLE");
    assert.equal(parsedWithAccount.items[0].worker_account_linked, false);
  } finally {
    Module._load = origLoad;
    Module._extensions[".ts"] = origTs;
    Module._extensions[".tsx"] = origTsx;
  }

  // Structural guarantees: no client-side episode_count===0 filtering, exact copy, pagination, pills & VN dates
  assert.doesNotMatch(source, /items\.filter\(\(item\)\s*=>\s*item\.episode_count === 0\)/);
  assert.match(source, /Hồ sơ NLĐ \/ Chưa vào dự án/);
  assert.match(source, /Tìm hồ sơ NLĐ theo tên, CCCD, mã NLD hoặc mã đợt/);
  assert.match(source, /Tra cứu hồ sơ NLĐ/);
  assert.match(source, /Chưa vào dự án \(hồ sơ đã có mã NLD-, chưa gắn đợt làm việc\)/);
  assert.match(source, /onlyUnattached:\s*nextOnlyUnassigned/);
  assert.match(source, /Đang hiển thị \{rangeStart\}–\{rangeEnd\} \/ \{total\}/);
  assert.match(source, /data-testid="root-profile-page-prev"[\s\S]{0,500}Trang trước/);
  assert.match(source, /data-testid="root-profile-page-next"[\s\S]{0,500}Trang sau/);
  assert.match(source, /<StatusBadge tone="success" dot>\s*Đang làm \(\{activeCount\}\)/);
  assert.match(source, /<StatusBadge tone="neutral">\s*Đã nghỉ \(\{offCount\}\)/);

  // Displayed dates use formatVnDate / formatVnDateTime
  assert.match(source, /formatVnDate\(filters\.firstWorkDateFrom\)/);
  assert.match(source, /formatVnDate\(filters\.firstWorkDateTo\)/);
  assert.match(source, /formatVnDate\(today\)/);
  assert.match(source, /formatVnDate\(row\.first_work_date\)/);
  assert.match(source, /formatVnDateTime\(item\.updated_at\)/);

  // R3 + Item 4: "Tạo tài khoản" label and compact w-fit pill right-aligned in WorkerTable
  assert.match(source, /data-testid=\{`root-profile-provision-\$\{item\.worker_code\}`\}/);
  assert.match(source, /"Tạo tài khoản"/);
  assert.doesNotMatch(source, /Tạo tài khoản đăng nhập/);
  assert.match(source, /<WorkerAccountQuickCreate[\s\S]{0,120}className=\{rowPrimaryBtn\}/);
  assert.doesNotMatch(source, /className=\{rowPrimaryBtn \+ " w-full"\}/);
  assert.match(source, /Cần xác minh CCCD \/ hồ sơ/);
  assert.match(source, /WorkerAccountProvisionDialog/);
  assert.match(source, /const sameWorker = Boolean\(resolvedWorkerId && row\.worker_id === resolvedWorkerId\)/);
});

test("Req 1-3: 3-tab Workers page gates review-holds with 0 HTTP 403, pushes history on tab clicks, updates live OPEN badge, and keeps Xóa bộ lọc vs Xóa tìm kiếm distinct", async () => {
  const Module = (await import("node:module")).default;
  const path = (await import("node:path")).default;
  const ts = (await import("typescript")).default;
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const origLoad = Module._load;
  const origTs = Module._extensions[".ts"];
  const origTsx = Module._extensions[".tsx"];
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;

  let activeInst = null;
  const equalDeps = (a, b) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const reactShim = {
    __esModule: true,
    Fragment: "Fragment",
    createContext(defaultValue) {
      return { Provider: ({ children }) => children, _currentValue: defaultValue };
    },
    useContext(ctx) {
      return ctx?._currentValue;
    },
    useState(initial) {
      const inst = activeInst;
      const i = inst.cursor++;
      if (!inst.slots[i]) inst.slots[i] = { value: typeof initial === "function" ? initial() : initial };
      const slot = inst.slots[i];
      return [
        slot.value,
        (next) => {
          if (inst.unmounted) return;
          const v = typeof next === "function" ? next(slot.value) : next;
          if (!Object.is(v, slot.value)) {
            slot.value = v;
            inst.dirty = true;
          }
        },
      ];
    },
    useRef(initial) {
      const inst = activeInst;
      const i = inst.cursor++;
      if (!inst.slots[i]) inst.slots[i] = { current: initial };
      return inst.slots[i];
    },
    useMemo(fn, deps) {
      const inst = activeInst;
      const i = inst.cursor++;
      const slot = inst.slots[i];
      if (!slot || deps === undefined || !equalDeps(slot.deps, deps)) {
        const value = fn();
        inst.slots[i] = { deps, value };
        return value;
      }
      return slot.value;
    },
    useCallback(fn, deps) {
      return reactShim.useMemo(() => fn, deps);
    },
    useEffect(effect, deps) {
      const inst = activeInst;
      const i = inst.cursor++;
      const prev = inst.slots[i];
      if (!prev || deps === undefined || !equalDeps(prev.deps, deps)) {
        const slot = { deps, cleanup: prev?.cleanup ?? null, setupFn: effect, registered: false };
        inst.slots[i] = slot;
        inst.pendingEffects.push(() => {
          if (typeof slot.cleanup === "function") {
            const fn = slot.cleanup;
            slot.cleanup = null;
            fn();
          }
          if (inst.unmounted) return;
          const cleanup = slot.setupFn();
          slot.cleanup = typeof cleanup === "function" ? cleanup : null;
          if (!slot.registered) {
            slot.registered = true;
            inst.cleanups.add(() => {
              if (typeof slot.cleanup === "function") {
                const fn = slot.cleanup;
                slot.cleanup = null;
                fn();
              }
            });
          }
        });
      } else {
        prev.setupFn = effect;
      }
    },
    useId() {
      return reactShim.useRef(`tabs-id-${activeInst.cursor}`).current;
    },
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key: key ?? null });
  const makeStub = (name) => {
    const fn = ({ children }) => jsx("div", { children });
    Object.defineProperty(fn, "name", { value: name });
    return fn;
  };
  const ReviewHoldsStub = makeStub("WorkerReviewHoldsPanel");
  const LinkStub = ({ href, children, ...rest }) => jsx("a", { href, ...rest, children });
  const DialogStub = new Proxy({}, { get: (_, p) => (p === "__esModule" ? true : makeStub(String(p))) });
  const collectNodes = (node, out = []) => {
    if (node == null || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const item of node) collectNodes(item, out);
      return out;
    }
    if ("type" in node) {
      out.push(node);
      if (typeof node.type === "function" && node.type !== ReviewHoldsStub && !node.type.__isStub) {
        try {
          collectNodes(node.type(node.props ?? {}), out);
        } catch {
          // ignore stateful child components (e.g. RootProfileSearchPanel mounted directly)
        }
      } else {
        for (const value of Object.values(node.props ?? {})) {
          if (value && typeof value === "object") collectNodes(value, out);
        }
      }
    }
    return out;
  };
  const textOf = (node) => {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textOf).join("");
    if (typeof node === "object" && "props" in node) return textOf(node.props?.children);
    return "";
  };

  const WORKER_1 = "33333333-3333-4333-8333-333333333333";
  const popListeners = new Set();
  const pushStateCalls = [];
  const replaceStateCalls = [];
  const fakeWindow = {
    location: { pathname: "/direct-entry/workers", search: "?scope=managed&project_id=PRJ_A" },
    history: {
      pushState(_state, _title, url) {
        pushStateCalls.push(String(url));
        const parsed = new URL(String(url), "https://app.example");
        fakeWindow.location.pathname = parsed.pathname;
        fakeWindow.location.search = parsed.search;
      },
      replaceState(_state, _title, url) {
        replaceStateCalls.push(String(url));
        const parsed = new URL(String(url), "https://app.example");
        fakeWindow.location.pathname = parsed.pathname;
        fakeWindow.location.search = parsed.search;
      },
    },
    addEventListener(type, fn) {
      if (type === "popstate") popListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "popstate") popListeners.delete(fn);
    },
    dispatchEvent(event) {
      if (event.type === "popstate") {
        for (const fn of [...popListeners]) fn(event);
      }
      return true;
    },
  };

  const fetchedUrls = [];
  let reviewHoldFetchStatus = 200;
  let reviewHoldOpenTotal = 17;
  let workerDelayResolve = null;
  const workerOpsPath = path.join(repoRoot, "src", "components", "direct-entry", "worker-operations.tsx");
  const req = Module.createRequire(path.join(repoRoot, "package.json"));
  delete req.cache[workerOpsPath];

  const mounts = [];
  const mountWithProps = async (initialProps) => {
    let currentProps = initialProps;
    const { WorkerOperations } = req("./src/components/direct-entry/worker-operations.tsx");
    const inst = {
      slots: [],
      cursor: 0,
      dirty: true,
      unmounted: false,
      pendingEffects: [],
      cleanups: new Set(),
      tree: null,
    };
    mounts.push(inst);
    const render = () => {
      inst.cursor = 0;
      inst.dirty = false;
      activeInst = inst;
      try {
        inst.tree = WorkerOperations(currentProps);
      } finally {
        activeInst = null;
      }
    };
    const flush = async () => {
      for (let i = 0; i < 6; i += 1) {
        let guard = 0;
        while (!inst.unmounted && guard++ < 30) {
          if (inst.dirty) render();
          const effects = inst.pendingEffects.splice(0);
          if (effects.length === 0) break;
          for (const eff of effects) eff();
        }
        if (inst.dirty && !inst.unmounted) render();
        await new Promise((resolve) => setImmediate(resolve));
      }
    };
    const rerender = async (nextProps) => {
      currentProps = nextProps;
      inst.dirty = true;
      await flush();
    };
    await flush();
    return { inst, flush, rerender };
  };

  try {
    globalThis.window = fakeWindow;
    globalThis.fetch = async (url) => {
      const urlStr = String(url);
      fetchedUrls.push(urlStr);
      if (urlStr.startsWith("/api/direct-entry/worker-profiles/review-holds")) {
        if (reviewHoldFetchStatus !== 200) {
          return Response.json({ ok: false, code: "WORKER_REVIEW_HOLD_ACCESS_DENIED" }, { status: reviewHoldFetchStatus });
        }
        return Response.json(
          { ok: true, total_count: reviewHoldOpenTotal, limit: 1, offset: 0, items: [] },
          { status: 200 },
        );
      }
      if (urlStr.startsWith("/api/direct-entry/workers?")) {
        if (workerDelayResolve) {
          await new Promise((resolve) => {
            workerDelayResolve = resolve;
          });
        }
        return Response.json(
          {
            ok: true,
            items: [],
            scope: "managed",
            page_size: 25,
            has_more: false,
            next_cursor: null,
            authorization_date: "2026-12-06",
            summary: { total_workers: 0, project_count: 0, recruiter_count: 0 },
          },
          { status: 200 },
        );
      }
      return Response.json({ ok: true }, { status: 200 });
    };

    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === "react") return reactShim;
      if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (request === "next/link") return { __esModule: true, default: LinkStub };
      if (request === "radix-ui") return { __esModule: true, Dialog: DialogStub };
      if (request.endsWith(".css")) return new Proxy({}, { get: (_, p) => String(p) });
      if (request === "@/components/direct-entry/worker-review-holds-panel") {
        return { __esModule: true, WorkerReviewHoldsPanel: ReviewHoldsStub };
      }
      if (request === "@/components/ui/notify-provider") {
        const noop = () => {};
        return { __esModule: true, useNotify: () => ({ success: noop, error: noop, warning: noop, info: noop }) };
      }
      if (request === "@/components/ui/button") return { __esModule: true, buttonClasses: () => "btn" };
      if (request === "lucide-react") {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              return makeStub(String(prop));
            },
          },
        );
      }
      if (request === "@/components/ui/badge") {
        return {
          __esModule: true,
          StatusBadge: ({ children, dataTestId }) => jsx("span", { "data-testid": dataTestId, children }),
          submissionStateBadgeProps: () => ({ tone: "neutral", label: "" }),
        };
      }
      if (request === "@/components/ui/page-shell") {
        return {
          __esModule: true,
          PageHeader: ({ title, badge, actions }) => jsx("header", { children: [title, badge, actions] }),
        };
      }
      if (request === "@/components/ui/filter-toolbar") {
        return {
          __esModule: true,
          FilterToolbar: ({ children, summary, actions }) =>
            jsx("div", { "data-has-actions": actions !== undefined, children: [summary, actions, children] }),
        };
      }
      if (request === "@/components/ui/data-table") {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              if (typeof prop === "string" && prop.startsWith("DATA_TABLE_")) return prop;
              return ({ children }) => jsx("div", { children });
            },
          },
        );
      }
      if (request === "@/components/app-shell/transfer-notifications-control") {
        return { __esModule: true, WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT: "evt" };
      }
      if (request === "@/lib/direct-entry/worker-detail-projection") {
        return { __esModule: true, fetchWorkerDetail: async () => null };
      }
      if (request.startsWith("@/components/")) {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              if (prop === "WORKER_LOCKED_NATIONAL_ID_HINT") return "locked";
              return makeStub(String(prop));
            },
          },
        );
      }
      if (request.startsWith("@/")) {
        return origLoad.call(this, path.join(repoRoot, "src", request.slice(2)), parent, isMain);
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

    // 1. Recruiter/PM (canManageReviewHolds=false): 2 tabs only, ZERO /review-holds fetches, ?tab=review-holds fails closed to workers
    fetchedUrls.length = 0;
    fakeWindow.location.search = "?scope=managed&tab=review-holds";
    const pmMount = await mountWithProps({
      allowedTabs: ["managed", "recruited"],
      canReadCatalog: false,
      canExport: true,
      canManageReviewHolds: false,
      initialPageTab: "review-holds",
      initialScope: "managed",
    });
    assert.equal(fetchedUrls.some((u) => u.includes("review-holds")), false);
    const pmTabWorkers = collectNodes(pmMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-tab-workers");
    const pmTabProfiles = collectNodes(pmMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-tab-profiles");
    assert.ok(pmTabWorkers);
    assert.equal(pmTabProfiles, undefined, "Item 5.2 removed standalone Hồ sơ NLĐ top tab");
    assert.equal(textOf(pmTabWorkers), "Đợt làm việc");
    assert.equal(collectNodes(pmMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-tab-review-holds"), undefined);
    assert.ok(collectNodes(pmMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-panel-workers"));

    // 2. Authorized admin/reviewer: fetches ?status=OPEN&limit=1&offset=0 on mount, shows badge=17, pushes history on tab clicks, and updates badge live
    fetchedUrls.length = 0;
    pushStateCalls.length = 0;
    fakeWindow.location.search = "?scope=managed&project_id=PRJ_A";
    const adminMount = await mountWithProps({
      allowedTabs: ["managed", "all"],
      canReadCatalog: false,
      canExport: true,
      canManageReviewHolds: true,
      initialScope: "managed",
      initialProjectId: "PRJ_A",
    });
    assert.ok(fetchedUrls.includes("/api/direct-entry/worker-profiles/review-holds?status=OPEN&limit=1&offset=0"));
    const badgeNode = collectNodes(adminMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "workers-page-tab-review-holds-badge",
    );
    assert.ok(badgeNode);
    assert.equal(textOf(badgeNode), "17");

    // Verify FilterToolbar omits actions prop and Xóa bộ lọc is visible even while workerPage is loading
    const toolbar = collectNodes(adminMount.inst.tree).find((n) => n.props?.["data-has-actions"] !== undefined);
    assert.equal(toolbar.props["data-has-actions"], false);
    assert.ok(collectNodes(adminMount.inst.tree).find((n) => n.props?.["data-testid"] === "worker-clear-filters"));

    // Export button visible on Danh sách NLĐ
    assert.ok(collectNodes(adminMount.inst.tree).find((n) => n.type === "button" && textOf(n) === "Xuất Excel"));

    // Xóa tìm kiếm clears ONLY filters.search while keeping status + projectId; Xóa bộ lọc clears ALL filters
    const searchInput = () =>
      collectNodes(adminMount.inst.tree).find((n) => n.type === "input" && n.props?.type === "search");
    const statusSelect = () =>
      collectNodes(adminMount.inst.tree).find(
        (n) => n.type === "select" && n.props?.["data-testid"] === undefined && collectNodes(n).some((o) => o.props?.value === "ON"),
      );
    searchInput().props.onChange({ target: { value: "Nguyễn" } });
    await adminMount.flush();
    statusSelect().props.onChange({ target: { value: "ON" } });
    await adminMount.flush();
    assert.equal(searchInput().props.value, "Nguyễn");
    assert.equal(statusSelect().props.value, "ON");

    const clearSearchBtn = collectNodes(adminMount.inst.tree).find(
      (n) => n.type === "button" && textOf(n) === "Xóa tìm kiếm",
    );
    clearSearchBtn.props.onClick();
    await adminMount.flush();
    assert.equal(searchInput().props.value, "");
    assert.equal(statusSelect().props.value, "ON");

    searchInput().props.onChange({ target: { value: "Trần" } });
    await adminMount.flush();
    collectNodes(adminMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === "worker-clear-filters")
      .props.onClick();
    await adminMount.flush();
    assert.equal(searchInput().props.value, "");
    assert.equal(statusSelect().props.value, "");

    // Toggle Chưa vào dự án (hồ sơ gốc) -> hides Xuất Excel, updates URL ?only_unattached=true, mounts RootProfileSearchPanel
    replaceStateCalls.length = 0;
    const unattachedToggle = collectNodes(adminMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "worker-filter-only-unattached",
    );
    assert.ok(unattachedToggle);
    unattachedToggle.props.onChange({ target: { checked: true } });
    await adminMount.flush();
    assert.equal(
      collectNodes(adminMount.inst.tree).find((n) => n.type === "button" && textOf(n) === "Xuất Excel"),
      undefined,
    );
    const profilesHeader = collectNodes(adminMount.inst.tree).find((n) => n.type === "header");
    assert.ok(profilesHeader);
    assert.ok(textOf(profilesHeader).includes("Chưa vào dự án"));
    const rootPanel = collectNodes(adminMount.inst.tree).find(
      (n) => typeof n.type === "function" && n.type.name === "RootProfileSearchPanel",
    );
    assert.ok(rootPanel);
    assert.equal(rootPanel.props.embeddedUnattachedMode, true);

    // Clicking "Xem đợt làm việc" (onFilterByWorkerId) pushes history & resets to Đợt làm việc with worker_id
    pushStateCalls.length = 0;
    rootPanel.props.onFilterByWorkerId(WORKER_1);
    await adminMount.flush();
    assert.equal(pushStateCalls.length, 1);
    assert.equal(pushStateCalls[0], `/direct-entry/workers?scope=managed&worker_id=${WORKER_1}`);
    assert.ok(collectNodes(adminMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-panel-workers"));

    // Click Đối chiếu & chuyển dự án -> pushes ?tab=review-holds, mounts embedded WorkerReviewHoldsPanel, updates badge live
    pushStateCalls.length = 0;
    collectNodes(adminMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === "workers-page-tab-review-holds")
      .props.onClick();
    await adminMount.flush();
    assert.equal(pushStateCalls.length, 1);
    assert.equal(
      pushStateCalls[0],
      `/direct-entry/workers?scope=managed&worker_id=${WORKER_1}&tab=review-holds`,
    );
    const holdsStub = collectNodes(adminMount.inst.tree).find((n) => n.type === ReviewHoldsStub);
    assert.ok(holdsStub);
    assert.equal(holdsStub.props.embeddedInTab, true);
    holdsStub.props.onOpenCountChange(15);
    await adminMount.flush();
    assert.equal(
      textOf(
        collectNodes(adminMount.inst.tree).find(
          (n) => n.props?.["data-testid"] === "workers-page-tab-review-holds-badge",
        ),
      ),
      "15",
    );

    // Browser Back popstate to legacy ?tab=profiles preserves scope & worker_id, enables Chưa vào dự án in unified view without calling replaceState
    replaceStateCalls.length = 0;
    fakeWindow.location.search = `?scope=managed&worker_id=${WORKER_1}&tab=profiles`;
    fakeWindow.dispatchEvent({ type: "popstate" });
    await adminMount.flush();
    assert.equal(replaceStateCalls.length, 0);
    assert.ok(collectNodes(adminMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-panel-workers"));
    assert.ok(collectNodes(adminMount.inst.tree).find((n) => typeof n.type === "function" && n.type.name === "RootProfileSearchPanel"));

    // Fail-closed: if /review-holds returns 403 on mount, hide the tab cleanly
    reviewHoldFetchStatus = 403;
    fakeWindow.location.search = "?scope=managed&tab=review-holds";
    const deniedMount = await mountWithProps({
      allowedTabs: ["managed"],
      canReadCatalog: false,
      canManageReviewHolds: true,
      initialPageTab: "review-holds",
      initialScope: "managed",
    });
    assert.equal(
      collectNodes(deniedMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-tab-review-holds"),
      undefined,
    );
    assert.ok(
      collectNodes(deniedMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-panel-workers"),
    );

    // Direct deep-link ?tab=profiles mounts unified view with Chưa vào dự án active and without fetching /api/direct-entry/workers
    fetchedUrls.length = 0;
    reviewHoldFetchStatus = 200;
    fakeWindow.location.search = "?scope=managed&tab=profiles";
    const profilesDeepLinkMount = await mountWithProps({
      allowedTabs: ["managed", "all"],
      canReadCatalog: false,
      canManageReviewHolds: true,
      initialPageTab: "profiles",
      initialScope: "managed",
    });
    assert.ok(
      collectNodes(profilesDeepLinkMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-panel-workers"),
    );
    assert.ok(
      collectNodes(profilesDeepLinkMount.inst.tree).find(
        (n) => typeof n.type === "function" && n.type.name === "RootProfileSearchPanel",
      ),
    );
    assert.equal(fetchedUrls.some((u) => u.startsWith("/api/direct-entry/workers?")), false);

    // Direct deep-link ?tab=review-holds for authorized actor mounts embedded WorkerReviewHoldsPanel
    fakeWindow.location.search = "?scope=managed&tab=review-holds";
    const holdsDeepLinkMount = await mountWithProps({
      allowedTabs: ["managed", "all"],
      canReadCatalog: false,
      canManageReviewHolds: true,
      initialPageTab: "review-holds",
      initialScope: "managed",
    });
    assert.ok(
      collectNodes(holdsDeepLinkMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-panel-review-holds"),
    );
    assert.ok(collectNodes(holdsDeepLinkMount.inst.tree).find((n) => n.type === ReviewHoldsStub && n.props?.embeddedInTab === true));

    // Transfer notification deep-link (?scope=managed&project_id=PRJ_A&entry_id=...) opens Tab 1 filtered to exact entry_id
    const ENTRY_1 = "44444444-4444-4444-8444-444444444444";
    fetchedUrls.length = 0;
    fakeWindow.location.search = `?scope=managed&project_id=PRJ_A&entry_id=${ENTRY_1}`;
    const transferMount = await mountWithProps({
      allowedTabs: ["managed", "recruited"],
      canReadCatalog: false,
      canManageReviewHolds: false,
      initialScope: "managed",
      initialProjectId: "PRJ_A",
      initialEntryId: ENTRY_1,
    });
    assert.ok(
      collectNodes(transferMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-panel-workers"),
    );
    assert.ok(
      collectNodes(transferMount.inst.tree).find((n) => n.props?.["data-testid"] === "worker-entry-focus-banner"),
    );
    assert.ok(
      fetchedUrls.some(
        (u) => u.startsWith("/api/direct-entry/workers?") && u.includes("scope=managed") && u.includes("project_id=PRJ_A") && u.includes(`entry_id=${ENTRY_1}`),
      ),
    );

    // Regression (S3-02/03 router.push from ?only_unattached=true): clicking a transfer notification while on
    // ?scope=managed&only_unattached=true must NOT snap window.location.search back via history.replaceState.
    fetchedUrls.length = 0;
    replaceStateCalls.length = 0;
    fakeWindow.location.search = "?scope=managed";
    const bellNavMount = await mountWithProps({
      allowedTabs: ["managed", "recruited"],
      canReadCatalog: false,
      canManageReviewHolds: false,
      initialScope: "managed",
    });
    collectNodes(bellNavMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === "worker-filter-only-unattached")
      .props.onChange({ target: { checked: true } });
    await bellNavMount.flush();
    assert.equal(fakeWindow.location.search, "?scope=managed&only_unattached=true");
    replaceStateCalls.length = 0;
    fetchedUrls.length = 0;
    // Simulate Next.js AppRouter history.pushState updating location before new RSC props commit
    fakeWindow.location.search = `?scope=managed&project_id=PRJ_A&entry_id=${ENTRY_1}`;
    await bellNavMount.rerender({
      allowedTabs: ["managed", "recruited"],
      canReadCatalog: false,
      canManageReviewHolds: false,
      initialScope: "managed",
    });
    assert.equal(replaceStateCalls.length, 0);
    assert.equal(fakeWindow.location.search, `?scope=managed&project_id=PRJ_A&entry_id=${ENTRY_1}`);
    await bellNavMount.rerender({
      allowedTabs: ["managed", "recruited"],
      canReadCatalog: false,
      canManageReviewHolds: false,
      initialScope: "managed",
      initialProjectId: "PRJ_A",
      initialEntryId: ENTRY_1,
    });
    assert.equal(replaceStateCalls.length, 0);
    assert.equal(fakeWindow.location.search, `?scope=managed&project_id=PRJ_A&entry_id=${ENTRY_1}`);
    assert.ok(
      collectNodes(bellNavMount.inst.tree).find((n) => n.props?.["data-testid"] === "workers-page-panel-workers"),
    );
    assert.ok(
      collectNodes(bellNavMount.inst.tree).find((n) => n.props?.["data-testid"] === "worker-entry-focus-banner"),
    );
    assert.ok(
      fetchedUrls.some(
        (u) => u.startsWith("/api/direct-entry/workers?") && u.includes("scope=managed") && u.includes("project_id=PRJ_A") && u.includes(`entry_id=${ENTRY_1}`),
      ),
    );
  } finally {
    for (const inst of mounts) {
      inst.unmounted = true;
      for (const cleanup of [...inst.cleanups]) cleanup();
    }
    delete req.cache[workerOpsPath];
    Module._load = origLoad;
    Module._extensions[".ts"] = origTs;
    Module._extensions[".tsx"] = origTsx;
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test("Temporary Loan UI guards: badges and Home PM / Full Admin gating on pending loan actions", () => {
  assert.match(source, /data-testid="worker-row-temporary-loan-badge"/);
  assert.match(source, /data-testid="worker-row-loan-home-project"/);
  assert.match(source, /data-testid="worker-row-active-loan-out-badge"/);
  assert.match(source, /data-testid="worker-row-kpi-suppressed"/);
  // Must gate inline Approve/Reject strictly on is_project_manager OR Full Admin (never generic canDirectEdit / Team Leader)
  assert.match(
    source,
    /row\.pending_loan_target_entry_id\s*&&\s*\(row\.is_project_manager === true \|\| canDecideTemporaryLoanAsAdmin\)/,
  );
  assert.doesNotMatch(
    source,
    /row\.pending_loan_target_entry_id\s*&&\s*canDirectEdit/,
  );
});

test("Item 1 (Hồ sơ NLĐ): Xem chi tiết opens WorkerDetailDialog in-place when episode_count > 0 and RootWorkerProfileDetailDialog when episode_count === 0 or out-of-scope", async () => {
  const rootDetailDialogSource = readFileSync(
    new URL("./root-worker-profile-detail-dialog.tsx", import.meta.url),
    "utf8",
  );

  // 1. Source & structural invariants
  assert.match(source, /data-testid=\{`root-profile-detail-\$\{item\.worker_code\}`\}/);
  assert.match(source, /openingDetailWorkerId === item\.worker_id \? "Đang mở…" : "Xem chi tiết"/);
  assert.match(source, /<RootWorkerProfileDetailDialog/);
  assert.match(rootDetailDialogSource, /^"use client";/);
  assert.equal(rootDetailDialogSource.includes("server-only"), false);
  assert.doesNotMatch(rootDetailDialogSource, /from "next\/image"|type="date"|\.rpc\(|storage_key|signed_url/);
  assert.match(rootDetailDialogSource, /<WorkerPortraitPanel/);
  assert.match(rootDetailDialogSource, /canUpload=\{false\}/);
  assert.match(rootDetailDialogSource, /<WorkerAccountProvisionControl/);
  assert.match(rootDetailDialogSource, /WORKER_LOCKED_NATIONAL_ID_HINT/);
  assert.match(rootDetailDialogSource, /data-testid="root-worker-profile-detail-dialog"/);
  assert.match(rootDetailDialogSource, /data-ui-overlay-motion="true"/);
  assert.match(rootDetailDialogSource, /data-ui-drawer-motion="right"/);
  assert.match(rootDetailDialogSource, /data-testid="root-worker-detail-attach-btn"/);
  assert.match(rootDetailDialogSource, /\+ Thêm vào dự án/);
  assert.match(rootDetailDialogSource, /env\(safe-area-inset-bottom\)/);

  // 2. Behavioral verification for both branches (episode_count > 0 & episode_count === 0)
  const Module = (await import("node:module")).default;
  const path = (await import("node:path")).default;
  const ts = (await import("typescript")).default;
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const origLoad = Module._load;
  const origTs = Module._extensions[".ts"];
  const origTsx = Module._extensions[".tsx"];
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;

  let activeInst = null;
  const equalDeps = (a, b) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const reactShim = {
    __esModule: true,
    Fragment: "Fragment",
    createContext(defaultValue) {
      return { Provider: ({ children }) => children, _currentValue: defaultValue };
    },
    useContext(ctx) {
      return ctx?._currentValue;
    },
    useState(initial) {
      const inst = activeInst;
      const i = inst.cursor++;
      if (!inst.slots[i]) inst.slots[i] = { value: typeof initial === "function" ? initial() : initial };
      const slot = inst.slots[i];
      return [
        slot.value,
        (next) => {
          if (inst.unmounted) return;
          const v = typeof next === "function" ? next(slot.value) : next;
          if (!Object.is(v, slot.value)) {
            slot.value = v;
            inst.dirty = true;
          }
        },
      ];
    },
    useRef(initial) {
      const inst = activeInst;
      const i = inst.cursor++;
      if (!inst.slots[i]) inst.slots[i] = { current: initial };
      return inst.slots[i];
    },
    useMemo(fn, deps) {
      const inst = activeInst;
      const i = inst.cursor++;
      const slot = inst.slots[i];
      if (!slot || deps === undefined || !equalDeps(slot.deps, deps)) {
        const value = fn();
        inst.slots[i] = { deps, value };
        return value;
      }
      return slot.value;
    },
    useCallback(fn, deps) {
      return reactShim.useMemo(() => fn, deps);
    },
    useEffect(effect, deps) {
      const inst = activeInst;
      const i = inst.cursor++;
      const prev = inst.slots[i];
      if (!prev || deps === undefined || !equalDeps(prev.deps, deps)) {
        const slot = { deps, cleanup: prev?.cleanup ?? null, setupFn: effect, registered: false };
        inst.slots[i] = slot;
        inst.pendingEffects.push(() => {
          if (typeof slot.cleanup === "function") {
            const fn = slot.cleanup;
            slot.cleanup = null;
            fn();
          }
          if (inst.unmounted) return;
          const cleanup = slot.setupFn();
          slot.cleanup = typeof cleanup === "function" ? cleanup : null;
          if (!slot.registered) {
            slot.registered = true;
            inst.cleanups.add(() => {
              if (typeof slot.cleanup === "function") {
                const fn = slot.cleanup;
                slot.cleanup = null;
                fn();
              }
            });
          }
        });
      } else {
        prev.setupFn = effect;
      }
    },
    useId() {
      return reactShim.useRef(`item1-id-${activeInst.cursor}`).current;
    },
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key: key ?? null });
  const makeStub = (name) => {
    const fn = ({ children }) => jsx("div", { children });
    fn.__isStub = true;
    Object.defineProperty(fn, "name", { value: name });
    return fn;
  };
  const WorkerDetailStub = makeStub("WorkerDetailDialog");
  const RootDetailStub = makeStub("RootWorkerProfileDetailDialog");
  const PortraitStub = makeStub("WorkerPortraitPanel");
  const AccountControlStub = makeStub("WorkerAccountProvisionControl");
  const VnDateStub = makeStub("VnDateField");
  const LinkStub = ({ href, children, ...rest }) => jsx("a", { href, ...rest, children });
  const DialogStub = new Proxy(
    {},
    {
      get(_, prop) {
        if (prop === "__esModule") return true;
        if (prop === "Root") return ({ open, children }) => (open ? jsx("div", { children }) : null);
        return ({ children, ...rest }) => jsx("div", { ...rest, children });
      },
    },
  );
  const collectNodes = (node, out = []) => {
    if (node == null || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const item of node) collectNodes(item, out);
      return out;
    }
    if ("type" in node) {
      out.push(node);
      if (typeof node.type === "function" && !node.type.__isStub) {
        try {
          collectNodes(node.type(node.props ?? {}), out);
        } catch {
          // Stateful child components are mounted explicitly below.
        }
      } else {
        for (const value of Object.values(node.props ?? {})) {
          if (value && typeof value === "object") collectNodes(value, out);
        }
      }
    }
    return out;
  };
  const textOf = (node) => {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textOf).join("");
    if (typeof node === "object" && "props" in node) return textOf(node.props?.children);
    return "";
  };

  const WORKER_WITH_EP = "aaaaaaaa-1111-4111-8111-111111111111";
  const WORKER_UNASSIGNED = "bbbbbbbb-2222-4222-8222-222222222222";
  const WORKER_OUT_OF_SCOPE = "cccccccc-3333-4333-8333-333333333333";
  const ENTRY_LATEST = "dddddddd-4444-4444-8444-444444444444";

  const pushStateCalls = [];
  const fakeWindow = {
    location: { pathname: "/direct-entry/workers", search: "?scope=managed&tab=profiles" },
    history: {
      pushState(_state, _title, url) {
        pushStateCalls.push(String(url));
      },
      replaceState() {},
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
  };

  const req = Module.createRequire(path.join(repoRoot, "package.json"));
  const workerOpsPath = path.join(repoRoot, "src/components/direct-entry/worker-operations.tsx");
  const rootDetailPath = path.join(
    repoRoot,
    "src/components/direct-entry/root-worker-profile-detail-dialog.tsx",
  );
  const mounts = [];
  const mountComponent = async (Component, props) => {
    const inst = {
      slots: [],
      cursor: 0,
      dirty: false,
      unmounted: false,
      pendingEffects: [],
      cleanups: new Set(),
      tree: null,
    };
    mounts.push(inst);
    const render = () => {
      inst.cursor = 0;
      inst.dirty = false;
      activeInst = inst;
      inst.tree = Component(props);
      activeInst = null;
      const effects = inst.pendingEffects.splice(0);
      for (const fn of effects) fn();
    };
    const flush = async () => {
      for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 0));
        if (inst.dirty) render();
        else break;
      }
    };
    render();
    await flush();
    return { inst, flush };
  };

  const requests = [];
  let stubWorkerDialogs = true;
  let profileDetailFixture = null;
  let patchResponseFixture = null;
  let privilegedResponseFixture = null;

  try {
    globalThis.window = fakeWindow;
    globalThis.fetch = async (url, init) => {
      const urlStr = String(url);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      const headers = init?.headers ?? {};
      requests.push({ url: urlStr, method, body, headers });

      if (urlStr.startsWith("/api/direct-entry/workers?") && urlStr.includes(`worker_id=${WORKER_WITH_EP}`)) {
        return Response.json(
          {
            ok: true,
            scope: "all",
            items: [
              {
                entry_id: ENTRY_LATEST,
                entry_version: 2,
                submission_state: "SUBMITTED",
                employee_code: "hrp-2026-000101",
                display_name: "Nguyễn Có Đợt",
                worker_id: WORKER_WITH_EP,
                worker_code: "NLD-0000101",
                project_id: "PRJ_A",
                project_display: "Dự án A",
                first_work_date: "2026-12-01",
                recruiter_id: "e1000000-0000-4000-8000-000000000001",
                recruiter_display: "Tuyển 1",
                labor_type: "TEMPORARY",
                labor_type_display: "Thời vụ",
                employment_status: "ON",
                payment: null,
                pending_request: null,
                last_decision: null,
                is_project_manager: true,
                allowed_actions: {
                  view: true,
                  view_pii: true,
                  view_payment: true,
                  propose_change: false,
                  propose_change_code: null,
                  direct_edit: true,
                },
              },
            ],
            next_cursor: null,
            has_more: false,
            page_size: 25,
            authorization_date: "2026-12-11",
            summary: { total_workers: 1, project_count: 1, recruiter_count: 1 },
          },
          { status: 200 },
        );
      }

      if (urlStr.startsWith("/api/direct-entry/workers?")) {
        return Response.json(
          {
            ok: true,
            scope: "all",
            items: [],
            next_cursor: null,
            has_more: false,
            page_size: 25,
            authorization_date: "2026-12-11",
            summary: { total_workers: 0, project_count: 0, recruiter_count: 0 },
          },
          { status: 200 },
        );
      }

      if (urlStr.endsWith("/privileged-edit") && method === "POST") {
        return Response.json(privilegedResponseFixture ?? { ok: true, profile: profileDetailFixture }, {
          status: 200,
        });
      }

      if (urlStr.startsWith("/api/direct-entry/worker-profiles/") && method === "PATCH") {
        return Response.json(patchResponseFixture ?? { ok: true, profile: profileDetailFixture }, {
          status: 200,
        });
      }

      if (urlStr.startsWith("/api/direct-entry/worker-profiles/") && method === "GET") {
        return Response.json({ ok: true, profile: profileDetailFixture }, { status: 200 });
      }

      return Response.json({ ok: true }, { status: 200 });
    };

    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === "react") return reactShim;
      if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (request === "next/link") return { __esModule: true, default: LinkStub };
      if (request === "radix-ui") return { __esModule: true, Dialog: DialogStub };
      if (request.endsWith(".css")) return new Proxy({}, { get: (_, p) => String(p) });
      if (request === "@/components/ui/notify-provider") {
        const noop = () => {};
        return { __esModule: true, useNotify: () => ({ success: noop, error: noop, warning: noop, info: noop }) };
      }
      if (request === "@/components/ui/button") return { __esModule: true, buttonClasses: () => "btn" };
      if (request === "lucide-react") {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              return makeStub(String(prop));
            },
          },
        );
      }
      if (request === "@/components/ui/badge") {
        return {
          __esModule: true,
          StatusBadge: ({ children, dataTestId }) => jsx("span", { "data-testid": dataTestId, children }),
          submissionStateBadgeProps: () => ({ tone: "neutral", label: "" }),
        };
      }
      if (request === "@/components/ui/vn-date-field") {
        return { __esModule: true, VnDateField: VnDateStub };
      }
      if (request === "@/components/ui/page-shell") {
        return {
          __esModule: true,
          PageHeader: ({ title, badge, actions }) => jsx("header", { children: [title, badge, actions] }),
        };
      }
      if (request === "@/components/ui/filter-toolbar") {
        return { __esModule: true, FilterToolbar: ({ children }) => jsx("div", { children }) };
      }
      if (request === "@/components/ui/data-table") {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              if (typeof prop === "string" && prop.startsWith("DATA_TABLE_")) return prop;
              return ({ children }) => jsx("div", { children });
            },
          },
        );
      }
      if (request === "@/components/app-shell/transfer-notifications-control") {
        return { __esModule: true, WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT: "evt" };
      }
      if (request === "@/lib/direct-entry/worker-detail-projection") {
        return { __esModule: true, fetchWorkerDetail: async () => null };
      }
      if (stubWorkerDialogs && request === "@/components/direct-entry/worker-detail-dialog") {
        return { __esModule: true, WorkerDetailDialog: WorkerDetailStub };
      }
      if (stubWorkerDialogs && request === "@/components/direct-entry/root-worker-profile-detail-dialog") {
        return { __esModule: true, RootWorkerProfileDetailDialog: RootDetailStub };
      }
      if (request === "./worker-portrait-panel") {
        return { __esModule: true, WorkerPortraitPanel: PortraitStub };
      }
      if (request === "./worker-account-provision-control") {
        return {
          __esModule: true,
          WORKER_LOCKED_NATIONAL_ID_HINT: "CCCD bị khóa theo tài khoản Cổng NLĐ.",
          WorkerAccountProvisionControl: AccountControlStub,
        };
      }
      if (request.startsWith("@/components/")) {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              if (prop === "WORKER_LOCKED_NATIONAL_ID_HINT") return "locked";
              return makeStub(String(prop));
            },
          },
        );
      }
      if (request.startsWith("@/")) {
        return origLoad.call(this, path.join(repoRoot, "src", request.slice(2)), parent, isMain);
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

    delete req.cache[workerOpsPath];
    const { WorkerOperations, resolveRootProfileEpisodeLookupScopes } = req(workerOpsPath);

    // Pure helper unit assertions
    assert.deepEqual(resolveRootProfileEpisodeLookupScopes(["managed", "all"], "managed"), ["all", "managed"]);
    assert.deepEqual(resolveRootProfileEpisodeLookupScopes(["managed", "recruited"], "recruited"), [
      "recruited",
      "managed",
    ]);
    assert.deepEqual(resolveRootProfileEpisodeLookupScopes(["uploader"], "uploader"), []);

    // Mount WorkerOperations on Tab Hồ sơ NLĐ
    const opsMount = await mountComponent(WorkerOperations, {
      allowedTabs: ["managed", "all"],
      canReadCatalog: false,
      canManageReviewHolds: false,
      workerPortalEnabled: true,
      initialPageTab: "profiles",
      initialScope: "managed",
    });

    const getRootPanelNode = () =>
      collectNodes(opsMount.inst.tree).find(
        (n) => typeof n.type === "function" && n.type.name === "RootProfileSearchPanel",
      );
    const getDetailDialogNode = () =>
      collectNodes(opsMount.inst.tree).find((n) => n.type === WorkerDetailStub);
    const getRootDialogNode = () =>
      collectNodes(opsMount.inst.tree).find((n) => n.type === RootDetailStub);

    assert.ok(getRootPanelNode());
    assert.equal(getDetailDialogNode().props.row, null);
    assert.equal(getRootDialogNode().props.item, null);

    // Branch 1a: episode_count > 0 with visible episode -> opens WorkerDetailDialog in-place without switching tabs
    requests.length = 0;
    pushStateCalls.length = 0;
    getRootPanelNode().props.onViewProfileDetail(
      {
        worker_id: WORKER_WITH_EP,
        worker_code: "NLD-0000101",
        display_name: "Nguyễn Có Đợt",
        national_id: "001234567890",
        national_id_masked: "001******890",
        episode_count: 2,
        matched_via: "LIST",
      },
      null,
    );
    await opsMount.flush();
    assert.ok(
      requests.some(
        (r) =>
          r.url.startsWith("/api/direct-entry/workers?") &&
          r.url.includes("scope=all") &&
          r.url.includes(`worker_id=${WORKER_WITH_EP}`),
      ),
    );
    assert.equal(getDetailDialogNode().props.row?.entry_id, ENTRY_LATEST);
    assert.equal(getDetailDialogNode().props.row?.worker_code, "NLD-0000101");
    assert.equal(getRootDialogNode().props.item, null);
    assert.ok(
      collectNodes(opsMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "workers-page-panel-workers",
      ),
    );
    assert.equal(pushStateCalls.length, 0);

    // Branch 2a: episode_count === 0 (Chưa vào dự án) -> 0 /workers calls, opens RootWorkerProfileDetailDialog in-place
    requests.length = 0;
    pushStateCalls.length = 0;
    getRootPanelNode().props.onViewProfileDetail(
      {
        worker_id: WORKER_UNASSIGNED,
        worker_code: "NLD-0000102",
        display_name: "Nguyễn Chưa Vào Dự Án",
        national_id: "001234567891",
        national_id_masked: "001******891",
        episode_count: 0,
        matched_via: "LIST",
      },
      null,
    );
    await opsMount.flush();
    assert.equal(
      requests.some((r) => r.url.startsWith("/api/direct-entry/workers?")),
      false,
    );
    assert.equal(getDetailDialogNode().props.row, null);
    assert.equal(getRootDialogNode().props.item?.worker_id, WORKER_UNASSIGNED);
    assert.equal(getRootDialogNode().props.item?.worker_code, "NLD-0000102");
    assert.ok(
      collectNodes(opsMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "workers-page-panel-workers",
      ),
    );
    assert.equal(pushStateCalls.length, 0);

    // Branch 2b: episode_count > 0 but 0 visible episodes in caller's scope -> falls back cleanly to RootWorkerProfileDetailDialog
    requests.length = 0;
    getRootPanelNode().props.onViewProfileDetail(
      {
        worker_id: WORKER_OUT_OF_SCOPE,
        worker_code: "NLD-0000103",
        display_name: "Trần Ngoài Phạm Vi",
        national_id: null,
        national_id_masked: "001******892",
        episode_count: 1,
        matched_via: "LIST",
      },
      null,
    );
    await opsMount.flush();
    assert.equal(getDetailDialogNode().props.row, null);
    assert.equal(getRootDialogNode().props.item?.worker_id, WORKER_OUT_OF_SCOPE);

    // 3. Mount real RootWorkerProfileDetailDialog + RootWorkerProfileDetailBody for Branch 2
    stubWorkerDialogs = false;
    delete req.cache[rootDetailPath];
    const {
      RootWorkerProfileDetailDialog,
      RootWorkerProfileDetailBody,
      extractRootProfileDetailMeta,
    } = req(rootDetailPath);

    assert.deepEqual(
      extractRootProfileDetailMeta(
        { ok: true, profile: { episode_count: 2, episodes: [{ entry_id: ENTRY_LATEST }] } },
        0,
      ),
      { episodeCount: 2, latestEpisodeEntryId: ENTRY_LATEST },
    );

    const unassignedTarget = {
      worker_id: WORKER_UNASSIGNED,
      worker_code: "NLD-0000102",
      display_name: "Nguyễn Chưa Vào Dự Án",
      national_id: "001234567891",
      national_id_masked: "001******891",
      episode_count: 0,
    };

    // 3a. Outer dialog shell renders title, NLD code, Chưa vào dự án & fails closed on + Thêm vào dự án until allowed_actions loads
    const shellMount = await mountComponent(RootWorkerProfileDetailDialog, {
      item: unassignedTarget,
      workerPortalEnabled: true,
      onOpenChange: () => {},
    });
    const shellNodes = collectNodes(shellMount.inst.tree);
    assert.ok(textOf(shellMount.inst.tree).includes("Chi tiết hồ sơ người lao động — Nguyễn Chưa Vào Dự Án"));
    assert.ok(textOf(shellMount.inst.tree).includes("NLD-0000102"));
    assert.ok(textOf(shellMount.inst.tree).includes("Chưa vào dự án"));
    // Fail-closed before onLoaded (loading or 403/404): + Thêm vào dự án must stay hidden
    assert.equal(
      shellNodes.find((n) => n.props?.["data-testid"] === "root-worker-detail-attach-btn"),
      undefined,
    );
    const bodyPropNode = shellNodes.find((n) => n.type === RootWorkerProfileDetailBody);
    assert.ok(bodyPropNode);

    const baseShellSnapshot = {
      worker_id: WORKER_UNASSIGNED,
      worker_code: "NLD-0000102",
      version: 2,
      display_name: "Nguyễn Chưa Vào Dự Án",
      gender: "FEMALE",
      date_of_birth: "1998-03-05",
      national_id: "001234567891",
      national_id_masked: "001******891",
      national_id_issued_at: "2022-04-10",
      national_id_issued_place: "Cục CS QLHC",
      address: "Hà Nội",
      phone: "0901112222",
      cccd_locked: false,
    };

    // When onLoaded reports can_attach_project=true, show + Thêm vào dự án linking to /direct-entry?worker_id=...
    bodyPropNode.props.onLoaded(
      {
        ...baseShellSnapshot,
        allowed_actions: {
          can_intake_edit: true,
          can_privileged_edit: false,
          can_privileged_edit_cccd: false,
          can_attach_project: true,
        },
      },
      0,
    );
    await shellMount.flush();
    const attachLink = collectNodes(shellMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "root-worker-detail-attach-btn",
    );
    assert.ok(attachLink);
    assert.equal(attachLink.props.href, `/direct-entry?worker_id=${encodeURIComponent(WORKER_UNASSIGNED)}`);
    assert.equal(textOf(attachLink), "+ Thêm vào dự án");

    // When onLoaded reports can_attach_project=false, hide + Thêm vào dự án cleanly
    bodyPropNode.props.onLoaded(
      {
        ...baseShellSnapshot,
        allowed_actions: {
          can_intake_edit: false,
          can_privileged_edit: false,
          can_privileged_edit_cccd: false,
          can_attach_project: false,
        },
      },
      0,
    );
    await shellMount.flush();
    assert.equal(
      collectNodes(shellMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "root-worker-detail-attach-btn",
      ),
      undefined,
    );

    // 3b. Read-only body: GET profile, portrait panel, account control, NO edit button
    profileDetailFixture = {
      worker_id: WORKER_UNASSIGNED,
      worker_code: "NLD-0000102",
      version: 2,
      display_name: "Nguyễn Chưa Vào Dự Án",
      gender: "FEMALE",
      date_of_birth: "1998-03-05",
      national_id: "001234567891",
      national_id_masked: "001******891",
      national_id_issued_at: "2022-04-10",
      national_id_issued_place: "Cục CS QLHC",
      address: "Hà Nội",
      phone: "0901112222",
      cccd_locked: false,
      episode_count: 0,
      episodes: [],
      allowed_actions: {
        can_intake_edit: false,
        can_privileged_edit: false,
        can_privileged_edit_cccd: false,
        can_attach_project: false,
      },
    };
    requests.length = 0;
    const roBodyMount = await mountComponent(RootWorkerProfileDetailBody, {
      item: unassignedTarget,
      workerPortalEnabled: true,
      onLoaded: () => {},
    });
    assert.ok(
      requests.some(
        (r) => r.method === "GET" && r.url === `/api/direct-entry/worker-profiles/${WORKER_UNASSIGNED}`,
      ),
    );
    const roNodes = collectNodes(roBodyMount.inst.tree);
    assert.equal(
      roNodes.find((n) => n.props?.["data-testid"] === "root-worker-detail-edit-btn"),
      undefined,
    );
    const roPortrait = roNodes.find((n) => n.type === PortraitStub);
    assert.ok(roPortrait);
    assert.equal(roPortrait.props.canUpload, false);
    assert.equal(roPortrait.props.portrait?.status, "MISSING");
    const roAccount = roNodes.find((n) => n.type === AccountControlStub);
    assert.ok(roAccount);
    assert.equal(roAccount.props.workerId, WORKER_UNASSIGNED);
    assert.equal(roAccount.props.profileVersion, 2);

    // 3c. Editable body with locked CCCD -> locked banner shown, Đổi số CCCD hidden, PATCH personal field succeeds
    const updatedSnapshots = [];
    profileDetailFixture = {
      ...profileDetailFixture,
      cccd_locked: true,
      allowed_actions: {
        can_intake_edit: true,
        can_privileged_edit: true,
        can_privileged_edit_cccd: true,
        can_attach_project: true,
      },
    };
    patchResponseFixture = {
      ok: true,
      profile: {
        ...profileDetailFixture,
        version: 3,
        phone: "0988777666",
      },
    };
    requests.length = 0;
    const editBodyMount = await mountComponent(RootWorkerProfileDetailBody, {
      item: unassignedTarget,
      workerPortalEnabled: true,
      onLoaded: () => {},
      onProfileUpdated: (snap) => updatedSnapshots.push(snap),
    });

    assert.ok(
      collectNodes(editBodyMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "root-worker-detail-cccd-locked-banner",
      ),
    );

    // Open edit form -> Đổi số CCCD must stay hidden because cccd_locked=true
    collectNodes(editBodyMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === "root-worker-detail-edit-btn")
      .props.onClick();
    await editBodyMount.flush();
    assert.equal(
      collectNodes(editBodyMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "root-detail-change-cccd-btn",
      ),
      undefined,
    );

    // Update phone & submit PATCH /api/direct-entry/worker-profiles/[workerId]
    collectNodes(editBodyMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === "root-detail-edit-phone")
      .props.onChange({ target: { value: "0988777666" } });
    await editBodyMount.flush();
    await collectNodes(editBodyMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === "root-worker-detail-edit-form")
      .props.onSubmit({ preventDefault: () => {} });
    await editBodyMount.flush();

    const patchReq = requests.find((r) => r.method === "PATCH");
    assert.ok(patchReq);
    assert.equal(patchReq.url, `/api/direct-entry/worker-profiles/${WORKER_UNASSIGNED}`);
    assert.deepEqual(patchReq.body, {
      expected_version: 2,
      patch: { phone: "0988777666" },
    });
    assert.ok(typeof patchReq.headers["idempotency-key"] === "string");
    assert.equal(updatedSnapshots.length, 1);
    assert.equal(updatedSnapshots[0].version, 3);
    assert.equal(updatedSnapshots[0].phone, "0988777666");

    // 3d. Privileged CCCD edit when cccd_locked=false routes to POST .../privileged-edit with reason
    profileDetailFixture = {
      ...profileDetailFixture,
      version: 4,
      cccd_locked: false,
      allowed_actions: {
        can_intake_edit: true,
        can_privileged_edit: true,
        can_privileged_edit_cccd: true,
        can_attach_project: true,
      },
    };
    privilegedResponseFixture = {
      ok: true,
      profile: {
        ...profileDetailFixture,
        version: 5,
        national_id: "001999888777",
      },
    };
    requests.length = 0;
    const privBodyMount = await mountComponent(RootWorkerProfileDetailBody, {
      item: unassignedTarget,
      workerPortalEnabled: false,
      onLoaded: () => {},
    });
    collectNodes(privBodyMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === "root-worker-detail-edit-btn")
      .props.onClick();
    await privBodyMount.flush();
    collectNodes(privBodyMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === "root-detail-change-cccd-btn")
      .props.onClick();
    await privBodyMount.flush();
    collectNodes(privBodyMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === "root-detail-edit-national-id")
      .props.onChange({ target: { value: "001999888777" } });
    await privBodyMount.flush();
    collectNodes(privBodyMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === "root-detail-edit-reason")
      .props.onChange({ target: { value: "Sửa sai số CCCD lúc nhập hồ sơ" } });
    await privBodyMount.flush();
    await collectNodes(privBodyMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === "root-worker-detail-edit-form")
      .props.onSubmit({ preventDefault: () => {} });
    await privBodyMount.flush();

    const privReq = requests.find((r) => r.method === "POST" && r.url.endsWith("/privileged-edit"));
    assert.ok(privReq);
    assert.equal(privReq.url, `/api/direct-entry/worker-profiles/${WORKER_UNASSIGNED}/privileged-edit`);
    assert.deepEqual(privReq.body, {
      expected_version: 4,
      patch: { national_id: "001999888777" },
      reason: "Sửa sai số CCCD lúc nhập hồ sơ",
    });
  } finally {
    for (const inst of mounts) {
      inst.unmounted = true;
      for (const cleanup of [...inst.cleanups]) cleanup();
    }
    delete req.cache[workerOpsPath];
    delete req.cache[rootDetailPath];
    Module._load = origLoad;
    Module._extensions[".ts"] = origTs;
    Module._extensions[".tsx"] = origTsx;
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});


test("Wave 2 (Item 3): Chờ tiếp nhận từ CRM tab handles ?tab=crm-handoff deep-link, popstate, badge, 403 fail-open, and 3 actions (Xem chi tiết, Tiếp nhận & Gán dự án, Từ chối tiếp nhận)", async () => {
  const handoffsPanelSource = readFileSync(
    new URL("./crm-pending-handoffs-panel.tsx", import.meta.url),
    "utf8",
  );

  // 1. Source & structural invariants
  assert.match(source, /data-testid=\{value === "crm-handoff" \? "workers-tab-crm-handoff"/);
  assert.match(source, /Chờ tiếp nhận từ CRM/);
  assert.match(source, /<CrmPendingHandoffsPanel/);
  assert.match(handoffsPanelSource, /^"use client";/);
  assert.equal(handoffsPanelSource.includes("server-only"), false);
  assert.match(handoffsPanelSource, /<FormDialog/);
  assert.match(
    handoffsPanelSource,
    /VD: Ứng viên không đến nhận việc \/ Không đạt yêu cầu \/ Đổi dự án/,
  );
  assert.match(handoffsPanelSource, /bi:crm-notifications-changed/);
  assert.match(handoffsPanelSource, /"Idempotency-Key"/);

  // 2. Behavioral verification for WorkerOperations + CrmPendingHandoffsPanel
  const Module = (await import("node:module")).default;
  const path = (await import("node:path")).default;
  const ts = (await import("typescript")).default;
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const origLoad = Module._load;
  const origTs = Module._extensions[".ts"];
  const origTsx = Module._extensions[".tsx"];
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;

  let activeInst = null;
  const equalDeps = (a, b) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const reactShim = {
    __esModule: true,
    Fragment: "Fragment",
    createContext(defaultValue) {
      return { Provider: ({ children }) => children, _currentValue: defaultValue };
    },
    useContext(ctx) {
      return ctx?._currentValue;
    },
    useState(initial) {
      const inst = activeInst;
      const i = inst.cursor++;
      if (!inst.slots[i]) inst.slots[i] = { value: typeof initial === "function" ? initial() : initial };
      const slot = inst.slots[i];
      return [
        slot.value,
        (next) => {
          if (inst.unmounted) return;
          const v = typeof next === "function" ? next(slot.value) : next;
          if (!Object.is(v, slot.value)) {
            slot.value = v;
            inst.dirty = true;
          }
        },
      ];
    },
    useRef(initial) {
      const inst = activeInst;
      const i = inst.cursor++;
      if (!inst.slots[i]) inst.slots[i] = { current: initial };
      return inst.slots[i];
    },
    useMemo(fn, deps) {
      const inst = activeInst;
      const i = inst.cursor++;
      const slot = inst.slots[i];
      if (!slot || deps === undefined || !equalDeps(slot.deps, deps)) {
        const value = fn();
        inst.slots[i] = { deps, value };
        return value;
      }
      return slot.value;
    },
    useCallback(fn, deps) {
      return reactShim.useMemo(() => fn, deps);
    },
    useEffect(effect, deps) {
      const inst = activeInst;
      const i = inst.cursor++;
      const prev = inst.slots[i];
      if (!prev || deps === undefined || !equalDeps(prev.deps, deps)) {
        const slot = { deps, cleanup: prev?.cleanup ?? null, setupFn: effect, registered: false };
        inst.slots[i] = slot;
        inst.pendingEffects.push(() => {
          if (typeof slot.cleanup === "function") {
            const fn = slot.cleanup;
            slot.cleanup = null;
            fn();
          }
          if (inst.unmounted) return;
          const cleanup = slot.setupFn();
          slot.cleanup = typeof cleanup === "function" ? cleanup : null;
          if (!slot.registered) {
            slot.registered = true;
            inst.cleanups.add(() => {
              if (typeof slot.cleanup === "function") {
                const fn = slot.cleanup;
                slot.cleanup = null;
                fn();
              }
            });
          }
        });
      } else {
        prev.setupFn = effect;
      }
    },
    useId() {
      return reactShim.useRef(`w2-id-${activeInst.cursor}`).current;
    },
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key: key ?? null });
  const makeStub = (name) => {
    const fn = ({ children }) => jsx("div", { children });
    fn.__isStub = true;
    Object.defineProperty(fn, "name", { value: name });
    return fn;
  };
  const HandoffsPanelStub = makeStub("CrmPendingHandoffsPanel");
  const WorkerDetailStub = makeStub("WorkerDetailDialog");
  const RootDetailStub = makeStub("RootWorkerProfileDetailDialog");
  const LinkStub = ({ href, children, ...rest }) => jsx("a", { href, ...rest, children });
  const FormDialogStub = ({ open, children, dataTestId, title, description }) =>
    open ? jsx("div", { "data-testid": dataTestId, children: [title, description, children] }) : null;
  const DialogStub = new Proxy({}, { get: (_, p) => (p === "__esModule" ? true : makeStub(String(p))) });
  const collectNodes = (node, out = []) => {
    if (node == null || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const item of node) collectNodes(item, out);
      return out;
    }
    if ("type" in node) {
      out.push(node);
      if (typeof node.type === "function" && !node.type.__isStub) {
        try {
          collectNodes(node.type(node.props ?? {}), out);
        } catch {
          // Stateful child components are mounted explicitly.
        }
      } else {
        for (const value of Object.values(node.props ?? {})) {
          if (value && typeof value === "object") collectNodes(value, out);
        }
      }
    }
    return out;
  };
  const textOf = (node) => {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textOf).join("");
    if (typeof node === "object" && "props" in node) return textOf(node.props?.children);
    return "";
  };

  const CONV_1 = "11111111-aaaa-4aaa-8aaa-111111111111";
  const CONV_2 = "22222222-aaaa-4aaa-8aaa-222222222222";
  const WORKER_1 = "33333333-bbbb-4bbb-8bbb-333333333333";
  const WORKER_2 = "44444444-bbbb-4bbb-8bbb-444444444444";
  const handoffItemsFixture = [
    {
      conversion_id: CONV_1,
      care_cycle_id: "55555555-cccc-4ccc-8ccc-555555555555",
      worker_id: WORKER_1,
      worker_code: "NLD-0002947",
      full_name: "Nguyễn Thị Handoff",
      national_id: "001234567890",
      national_id_masked: "001******890",
      phone: "0912345678",
      target_project_id: "PRJ_B",
      target_project_name: "Dự án Beta",
      advisor_app_user_id: "66666666-dddd-4ddd-8ddd-666666666666",
      advisor_display_name: "Lê Chuyên Viên",
      advisor_recruiter_id: "55555555-eeee-4eee-8eee-555555555555",
      handoff_note: "Ứng viên đi làm sáng mai",
      created_at: "2026-12-11T02:30:00.000Z",
      protection_expires_at: "2026-12-25T02:30:00.000Z",
    },
    {
      conversion_id: CONV_2,
      care_cycle_id: "77777777-cccc-4ccc-8ccc-777777777777",
      worker_id: WORKER_2,
      worker_code: "NLD-0002999",
      full_name: "Trần Văn Thứ Hai",
      national_id: null,
      national_id_masked: "001******999",
      phone: "0987654321",
      target_project_id: "PRJ_C",
      target_project_name: "Dự án Gamma",
      advisor_app_user_id: "66666666-dddd-4ddd-8ddd-666666666666",
      advisor_display_name: "Lê Chuyên Viên",
      handoff_note: null,
      created_at: "2026-12-11T03:00:00.000Z",
      protection_expires_at: null,
    },
  ];

  const popListeners = new Set();
  const pushStateCalls = [];
  const replaceStateCalls = [];
  const dispatchedEvents = [];
  const fakeWindow = {
    location: { pathname: "/direct-entry/workers", search: "?scope=managed&tab=crm-handoff" },
    history: {
      pushState(_state, _title, url) {
        pushStateCalls.push(String(url));
        const parsed = new URL(String(url), "https://app.example");
        fakeWindow.location.pathname = parsed.pathname;
        fakeWindow.location.search = parsed.search;
      },
      replaceState(_state, _title, url) {
        replaceStateCalls.push(String(url));
        const parsed = new URL(String(url), "https://app.example");
        fakeWindow.location.pathname = parsed.pathname;
        fakeWindow.location.search = parsed.search;
      },
    },
    addEventListener(type, listener) {
      if (type === "popstate") popListeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === "popstate") popListeners.delete(listener);
    },
    dispatchEvent(event) {
      dispatchedEvents.push(event?.type ?? String(event));
      if (event?.type === "popstate") {
        for (const fn of popListeners) fn(event);
      }
      return true;
    },
  };

  const req = Module.createRequire(path.join(repoRoot, "package.json"));
  const workerOpsPath = path.join(repoRoot, "src/components/direct-entry/worker-operations.tsx");
  const handoffsPanelPath = path.join(
    repoRoot,
    "src/components/direct-entry/crm-pending-handoffs-panel.tsx",
  );
  const mounts = [];
  const mountComponent = async (Component, props) => {
    const inst = {
      slots: [],
      cursor: 0,
      dirty: false,
      unmounted: false,
      pendingEffects: [],
      cleanups: new Set(),
      tree: null,
    };
    mounts.push(inst);
    const render = () => {
      inst.cursor = 0;
      inst.dirty = false;
      activeInst = inst;
      inst.tree = Component(props);
      activeInst = null;
      const effects = inst.pendingEffects.splice(0);
      for (const fn of effects) fn();
    };
    const flush = async () => {
      for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
        await new Promise((r) => setTimeout(r, 0));
        if (inst.dirty) render();
        else break;
      }
    };
    render();
    await flush();
    return { inst, flush };
  };

  const requests = [];
  let handoffsGetStatus = 200;
  let stubPanel = true;

  try {
    globalThis.window = fakeWindow;
    globalThis.fetch = async (url, init) => {
      const urlStr = String(url);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      const headers = init?.headers ?? {};
      requests.push({ url: urlStr, method, body, headers });

      if (urlStr === "/api/crm/handoffs" && method === "GET") {
        if (handoffsGetStatus !== 200) {
          return Response.json({ ok: false, code: "CRM_FORBIDDEN" }, { status: handoffsGetStatus });
        }
        return Response.json(
          {
            ok: true,
            data: { total_count: handoffItemsFixture.length, items: handoffItemsFixture },
          },
          { status: 200 },
        );
      }
      if (urlStr === `/api/crm/handoffs/${CONV_1}/reject` && method === "POST") {
        return Response.json(
          {
            ok: true,
            data: {
              conversion_id: CONV_1,
              care_cycle_id: handoffItemsFixture[0].care_cycle_id,
              status: "REJECTED",
              reason: body?.reason ?? "",
              cycle_stage: "CONTACTING",
              replayed: false,
            },
          },
          { status: 200 },
        );
      }
      if (urlStr.startsWith("/api/direct-entry/workers?")) {
        return Response.json(
          {
            ok: true,
            scope: "managed",
            items: [],
            next_cursor: null,
            has_more: false,
            page_size: 25,
            authorization_date: "2026-12-11",
            summary: { total_workers: 0, project_count: 0, recruiter_count: 0 },
          },
          { status: 200 },
        );
      }
      return Response.json({ ok: true }, { status: 200 });
    };

    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === "react") return reactShim;
      if (request === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (request === "next/link") return { __esModule: true, default: LinkStub };
      if (request === "radix-ui") return { __esModule: true, Dialog: DialogStub };
      if (request.endsWith(".css")) return new Proxy({}, { get: (_, p) => String(p) });
      if (request === "@/components/ui/notify-provider") {
        const noop = () => {};
        return { __esModule: true, useNotify: () => ({ success: noop, error: noop, warning: noop, info: noop }) };
      }
      if (request === "@/components/ui/button") return { __esModule: true, buttonClasses: () => "btn" };
      if (request === "lucide-react") {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              return makeStub(String(prop));
            },
          },
        );
      }
      if (request === "@/components/ui/badge") {
        return {
          __esModule: true,
          StatusBadge: ({ children, dataTestId }) => jsx("span", { "data-testid": dataTestId, children }),
          submissionStateBadgeProps: () => ({ tone: "neutral", label: "" }),
        };
      }
      if (request === "@/components/ui/form-dialog") {
        return { __esModule: true, FormDialog: FormDialogStub };
      }
      if (request === "@/components/ui/page-shell") {
        return {
          __esModule: true,
          PageHeader: ({ title, badge, actions }) => jsx("header", { children: [title, badge, actions] }),
        };
      }
      if (request === "@/components/ui/filter-toolbar") {
        return { __esModule: true, FilterToolbar: ({ children }) => jsx("div", { children }) };
      }
      if (request === "@/components/ui/data-table") {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              if (typeof prop === "string" && prop.startsWith("DATA_TABLE_")) return prop;
              return ({ children }) => jsx("div", { children });
            },
          },
        );
      }
      if (request === "@/components/app-shell/transfer-notifications-control") {
        return { __esModule: true, WORKER_TRANSFER_NOTIFICATIONS_CHANGED_EVENT: "evt" };
      }
      if (request === "@/lib/direct-entry/worker-detail-projection") {
        return { __esModule: true, fetchWorkerDetail: async () => null };
      }
      if (request === "@/components/direct-entry/worker-detail-dialog") {
        return { __esModule: true, WorkerDetailDialog: WorkerDetailStub };
      }
      if (request === "@/components/direct-entry/root-worker-profile-detail-dialog") {
        return { __esModule: true, RootWorkerProfileDetailDialog: RootDetailStub };
      }
      if (stubPanel && request === "@/components/direct-entry/crm-pending-handoffs-panel") {
        const real = origLoad.call(this, handoffsPanelPath, parent, isMain);
        return { ...real, CrmPendingHandoffsPanel: HandoffsPanelStub };
      }
      if (request.startsWith("@/components/")) {
        return new Proxy(
          {},
          {
            get(_, prop) {
              if (prop === "__esModule") return true;
              if (prop === "WORKER_LOCKED_NATIONAL_ID_HINT") return "locked";
              return makeStub(String(prop));
            },
          },
        );
      }
      if (request.startsWith("@/")) {
        return origLoad.call(this, path.join(repoRoot, "src", request.slice(2)), parent, isMain);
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

    delete req.cache[handoffsPanelPath];
    delete req.cache[workerOpsPath];
    const {
      CrmPendingHandoffsPanel,
      buildCrmHandoffAcceptHref,
      parseCrmPendingHandoffsResponse,
      validateCrmHandoffRejectReason,
    } = req(handoffsPanelPath);
    const { WorkerOperations, buildWorkerDirectoryUrlSearch } = req(workerOpsPath);

    // Pure helper unit assertions
    assert.deepEqual(parseCrmPendingHandoffsResponse({ ok: false }), {
      total_count: 0,
      items: [],
      qlda_disputes_count: 0,
      qlda_disputes: [],
      actionable_total_count: 0,
    });
    assert.equal(
      parseCrmPendingHandoffsResponse({ ok: true, data: { total_count: 2, items: handoffItemsFixture } })
        .items.length,
      2,
    );
    assert.equal(
      buildCrmHandoffAcceptHref(WORKER_1, "PRJ_B"),
      `/direct-entry?worker_id=${WORKER_1}&project_id=PRJ_B`,
    );
    assert.equal(
      buildCrmHandoffAcceptHref(WORKER_1, "PRJ_B", "55555555-eeee-4eee-8eee-555555555555"),
      `/direct-entry?worker_id=${WORKER_1}&project_id=PRJ_B&recruiter_id=55555555-eeee-4eee-8eee-555555555555`,
    );
    assert.equal(validateCrmHandoffRejectReason("ab").ok, false);
    assert.equal(validateCrmHandoffRejectReason("a".repeat(501)).ok, false);
    assert.deepEqual(validateCrmHandoffRejectReason("  Không đến nhận việc  "), {
      ok: true,
      reason: "Không đến nhận việc",
    });
    assert.equal(
      buildWorkerDirectoryUrlSearch({
        pageTab: "crm-handoff",
        tab: "managed",
        projectId: "",
        entryId: "",
        workerId: "",
        intakeConfirmationStatus: "",
      }),
      "scope=managed&tab=crm-handoff",
    );

    // 2a. Deep-link ?tab=crm-handoff mounts tab + badge=2 + CrmPendingHandoffsPanel with 0 /workers calls
    requests.length = 0;
    const pmDeepLink = await mountComponent(WorkerOperations, {
      allowedTabs: ["managed"],
      canReadCatalog: false,
      canManageReviewHolds: false,
      initialPageTab: "crm-handoff",
      initialScope: "managed",
    });
    assert.equal(requests.some((r) => r.url.startsWith("/api/direct-entry/workers?")), false);
    const handoffTab = collectNodes(pmDeepLink.inst.tree).find(
      (n) => n.props?.["data-testid"] === "workers-tab-crm-handoff",
    );
    assert.ok(handoffTab);
    assert.ok(textOf(handoffTab).includes("Chờ tiếp nhận từ CRM"));
    const handoffBadge = collectNodes(pmDeepLink.inst.tree).find(
      (n) => n.props?.["data-testid"] === "workers-tab-crm-handoff-badge",
    );
    assert.ok(handoffBadge);
    assert.equal(textOf(handoffBadge), "2");
    assert.ok(
      collectNodes(pmDeepLink.inst.tree).find(
        (n) => n.props?.["data-testid"] === "workers-page-panel-crm-handoff",
      ),
    );
    const panelNode = collectNodes(pmDeepLink.inst.tree).find((n) => n.type === HandoffsPanelStub);
    assert.ok(panelNode);

    // Clicking Xem chi tiết from CRM handoff row reuses Item 1 detail flow in-place without switching tabs
    pushStateCalls.length = 0;
    panelNode.props.onViewWorkerDetail(handoffItemsFixture[0], null);
    await pmDeepLink.flush();
    assert.equal(
      collectNodes(pmDeepLink.inst.tree).find((n) => n.type === RootDetailStub)?.props?.item?.worker_id,
      WORKER_1,
    );
    assert.ok(
      collectNodes(pmDeepLink.inst.tree).find(
        (n) => n.props?.["data-testid"] === "workers-page-panel-crm-handoff",
      ),
    );
    assert.equal(pushStateCalls.length, 0);

    // Back/Forward popstate from ?tab=crm-handoff -> ?scope=managed switches tab cleanly without replaceState
    replaceStateCalls.length = 0;
    fakeWindow.location.search = "?scope=managed";
    fakeWindow.dispatchEvent({ type: "popstate" });
    await pmDeepLink.flush();
    assert.equal(replaceStateCalls.length, 0);
    assert.ok(
      collectNodes(pmDeepLink.inst.tree).find(
        (n) => n.props?.["data-testid"] === "workers-page-panel-workers",
      ),
    );

    // 2b. Fail-open on 403 (e.g. BoD-only): hides tab cleanly and falls back to Đợt làm việc
    handoffsGetStatus = 403;
    fakeWindow.location.search = "?scope=all&tab=crm-handoff";
    const bodMount = await mountComponent(WorkerOperations, {
      allowedTabs: ["all"],
      canReadCatalog: false,
      canManageReviewHolds: false,
      initialPageTab: "crm-handoff",
      initialScope: "all",
    });
    assert.equal(
      collectNodes(bodMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "workers-tab-crm-handoff",
      ),
      undefined,
    );
    assert.ok(
      collectNodes(bodMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "workers-page-panel-workers",
      ),
    );

    // 2c. Mount real CrmPendingHandoffsPanel: verify 3 buttons, accept href, reject FormDialog & POST + event
    handoffsGetStatus = 200;
    stubPanel = false;
    const countChanges = [];
    const detailClicks = [];
    dispatchedEvents.length = 0;
    requests.length = 0;
    const panelMount = await mountComponent(CrmPendingHandoffsPanel, {
      onViewWorkerDetail: (item) => detailClicks.push(item.worker_id),
      onPendingCountChange: (count) => countChanges.push(count),
    });

    const panelText = textOf(panelMount.inst.tree);
    assert.ok(panelText.includes("Nguyễn Thị Handoff"));
    assert.ok(panelText.includes("NLD-0002947"));
    assert.ok(panelText.includes("0912345678"));
    assert.ok(panelText.includes("Dự án Beta"));
    assert.ok(panelText.includes("Lê Chuyên Viên"));
    assert.ok(panelText.includes("Ứng viên đi làm sáng mai"));

    // Button 1: Xem chi tiết
    const detailBtn = collectNodes(panelMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === `crm-handoff-detail-${CONV_1}`,
    );
    assert.ok(detailBtn);
    detailBtn.props.onClick({ currentTarget: null });
    assert.deepEqual(detailClicks, [WORKER_1]);

    // Button 2: Tiếp nhận & Gán dự án link with worker_id + project_id + advisor_recruiter_id
    const acceptLink = collectNodes(panelMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === `crm-handoff-accept-${CONV_1}`,
    );
    assert.ok(acceptLink);
    assert.equal(
      acceptLink.props.href,
      `/direct-entry?worker_id=${WORKER_1}&project_id=PRJ_B&recruiter_id=55555555-eeee-4eee-8eee-555555555555`,
    );

    // Button 3: Từ chối tiếp nhận -> FormDialog -> validates 3..500 chars -> POST with Idempotency-Key -> removes row & decrements badge
    collectNodes(panelMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === `crm-handoff-reject-${CONV_1}`)
      .props.onClick({ currentTarget: null });
    await panelMount.flush();
    assert.ok(
      collectNodes(panelMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "crm-handoff-reject-dialog",
      ),
    );
    const reasonField = () =>
      collectNodes(panelMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "crm-handoff-reject-reason",
      );
    const rejectForm = () =>
      collectNodes(panelMount.inst.tree).find((n) => n.type === "form");
    reasonField().props.onChange({ target: { value: "ab" } });
    await panelMount.flush();
    await rejectForm().props.onSubmit({ preventDefault: () => {} });
    await panelMount.flush();
    assert.equal(requests.some((r) => r.method === "POST"), false);
    assert.ok(
      collectNodes(panelMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "crm-handoff-reject-error",
      ),
    );

    reasonField().props.onChange({ target: { value: "Ứng viên không đến nhận việc" } });
    await panelMount.flush();
    await rejectForm().props.onSubmit({ preventDefault: () => {} });
    await panelMount.flush();

    const rejectReq = requests.find((r) => r.method === "POST");
    assert.ok(rejectReq);
    assert.equal(rejectReq.url, `/api/crm/handoffs/${CONV_1}/reject`);
    assert.deepEqual(rejectReq.body, { reason: "Ứng viên không đến nhận việc" });
    assert.ok(typeof rejectReq.headers["Idempotency-Key"] === "string");
    assert.equal(
      collectNodes(panelMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === `crm-handoff-row-${CONV_1}`,
      ),
      undefined,
    );
    assert.ok(
      collectNodes(panelMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === `crm-handoff-row-${CONV_2}`,
      ),
    );
    assert.equal(countChanges[countChanges.length - 1], 1);
    assert.ok(dispatchedEvents.includes("bi:crm-notifications-changed"));

    // QLDA Dispute Section: parseCrmPendingHandoffsResponse + Đã xử lý / Từ chối xử lý khiếu nại
    const DISPUTE_1 = "77777777-aaaa-4aaa-8aaa-777777777771";
    const DISPUTE_2 = "77777777-bbbb-4bbb-8bbb-777777777772";
    const parsedWithDisputes = parseCrmPendingHandoffsResponse({
      ok: true,
      data: {
        total_count: 0,
        items: [],
        qlda_disputes_count: 2,
        actionable_total_count: 2,
        qlda_disputes: [
          {
            dispute_id: DISPUTE_1,
            version: 1,
            entry_id: "88888888-1111-4111-8111-888888888881",
            care_cycle_id: "99999999-1111-4111-8111-999999999991",
            worker_id: WORKER_1,
            worker_code: "NLD-0002947",
            worker_name: "Chu Hải Thuận",
            employee_code: "hrp-2026-004915",
            project_id: "PRJ_B",
            project_name: "Dự án Beta",
            first_work_date: "2026-12-11",
            claimant_app_user_id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1",
            claimant_display_name: "Nguyễn Kim Tú",
            current_entry_recruiter_name: "Nguyễn Quang Huy",
            live_entry_recruiter_name: "Nguyễn Quang Huy",
            reason: "Chăm sóc từ hồ sơ nghỉ việc, hẹn tới dự án sáng nay",
            qlda_response_status: "PENDING",
            created_at: "2026-12-11T09:00:00.000Z",
          },
          {
            dispute_id: DISPUTE_2,
            version: 1,
            entry_id: "88888888-2222-4222-8222-888888888882",
            care_cycle_id: null,
            worker_id: null,
            worker_code: null,
            worker_name: null,
            full_name: "Hoàng Văn Tranh Chấp",
            employee_code: "hrp-2026-004916",
            project_id: "PRJ_B",
            project_name: "Dự án Beta",
            first_work_date: "2026-12-11",
            claimant_app_user_id: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaa1",
            claimant_display_name: "Nguyễn Kim Tú",
            current_entry_recruiter_name: "Nguyễn Quang Huy",
            live_entry_recruiter_name: "Nguyễn Quang Huy",
            reason: "Khách nhắn Zalo hẹn qua dự án",
            qlda_response_status: "PENDING",
            created_at: "2026-12-11T09:05:00.000Z",
          },
        ],
      },
    });
    assert.equal(parsedWithDisputes.qlda_disputes_count, 2);
    assert.equal(parsedWithDisputes.actionable_total_count, 2);

    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      requests.push({ url, method, headers: init?.headers ?? {}, body });
      if (url === "/api/crm/handoffs" && method === "GET") {
        return Response.json(
          {
            ok: true,
            data: {
              total_count: 0,
              items: [],
              qlda_disputes_count: 2,
              actionable_total_count: 2,
              qlda_disputes: parsedWithDisputes.qlda_disputes,
            },
          },
          { status: 200 },
        );
      }
      if (url.endsWith("/qlda-respond") && method === "POST") {
        return Response.json({ ok: true, data: { status: "OK" } }, { status: 200 });
      }
      return Response.json({ ok: false }, { status: 404 });
    };

    const qldaCountChanges = [];
    const disputeMount = await mountComponent(CrmPendingHandoffsPanel, {
      openingDetailWorkerId: null,
      onViewWorkerDetail: (item) => detailClicks.push(item.worker_id),
      onPendingCountChange: (c) => qldaCountChanges.push(c),
    });
    const disputeText = textOf(disputeMount.inst.tree);
    assert.ok(disputeText.includes("Khiếu nại nguồn tuyển cần QLDA xác nhận"));
    assert.ok(disputeText.includes("Chu Hải Thuận"));
    assert.ok(disputeText.includes("Hoàng Văn Tranh Chấp"));
    assert.equal(disputeText.includes("Chưa rõ họ tên"), false);
    assert.ok(disputeText.includes("Đồng ý"));
    assert.ok(disputeText.includes("Từ chối"));
    assert.equal(disputeText.includes("Từ chối xử lý khiếu nại"), false);
    assert.equal(qldaCountChanges[qldaCountChanges.length - 1], 2);

    // 1-click Đồng ý on DISPUTE_1 -> immediately posts POST /api/crm/disputes/<id>/qlda-respond { decision: "HANDLED", note: null } without opening modal
    await collectNodes(disputeMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === `crm-qlda-dispute-handled-${DISPUTE_1}`)
      .props.onClick({ currentTarget: null });
    await disputeMount.flush();
    const qldaForms = () =>
      collectNodes(disputeMount.inst.tree).filter((n) => n.type === "form");

    const handledPost = requests.find(
      (r) => r.url === `/api/crm/disputes/${DISPUTE_1}/qlda-respond`,
    );
    assert.ok(handledPost);
    assert.deepEqual(handledPost.body, { decision: "HANDLED", note: null });
    assert.equal(qldaCountChanges[qldaCountChanges.length - 1], 1);

    // Click Từ chối on DISPUTE_2 -> opens dialog -> requires >=3 char note -> POST { decision: "DECLINED", note }
    collectNodes(disputeMount.inst.tree)
      .find((n) => n.props?.["data-testid"] === `crm-qlda-dispute-decline-${DISPUTE_2}`)
      .props.onClick({ currentTarget: null });
    await disputeMount.flush();
    const qldaNoteField = () =>
      collectNodes(disputeMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "crm-qlda-dispute-note",
      );
    qldaNoteField().props.onChange({ target: { value: "hi" } });
    await disputeMount.flush();
    await qldaForms()[qldaForms().length - 1].props.onSubmit({
      preventDefault: () => {},
    });
    await disputeMount.flush();
    assert.equal(
      requests.some((r) => r.url === `/api/crm/disputes/${DISPUTE_2}/qlda-respond`),
      false,
    );

    qldaNoteField().props.onChange({
      target: { value: "NLĐ tự đến cổng nhà máy đăng ký trực tiếp" },
    });
    await disputeMount.flush();
    await qldaForms()[qldaForms().length - 1].props.onSubmit({
      preventDefault: () => {},
    });
    await disputeMount.flush();
    const declinedPost = requests.find(
      (r) => r.url === `/api/crm/disputes/${DISPUTE_2}/qlda-respond`,
    );
    assert.ok(declinedPost);
    assert.deepEqual(declinedPost.body, {
      decision: "DECLINED",
      note: "NLĐ tự đến cổng nhà máy đăng ký trực tiếp",
    });
    assert.equal(qldaCountChanges[qldaCountChanges.length - 1], 0);
  } finally {
    for (const inst of mounts) {
      inst.unmounted = true;
      for (const cleanup of [...inst.cleanups]) cleanup();
    }
    delete req.cache[workerOpsPath];
    delete req.cache[handoffsPanelPath];
    Module._load = origLoad;
    Module._extensions[".ts"] = origTs;
    Module._extensions[".tsx"] = origTsx;
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test("PR #101 HF1: narrow-filter 403 on project_id/entry_id preserves managed & crm-handoff tabs and shows recovery CTA", () => {
  assert.match(
    source,
    /const isNarrowFiltered\s*=\s*snap\.filters\.projectId\.trim\(\)\s*!==\s*""\s*\|\|\s*\(snap\.filters\.entryId\s*\?\?\s*""\)\.trim\(\)\s*!==\s*"";/,
  );
  assert.match(source, /if\s*\(!isNarrowFiltered\)\s*\{[\s\S]{0,160}setRevokedTabs/);
  assert.match(source, /data-testid="worker-clear-narrow-filters"/);
  assert.match(source, /Xem tất cả dự án tôi quản lý/);
});

test("PR #104 Track A & Hotfix Items 1.2/1.3/2/3/4/5.2: ProposeDrawer reopen + PENDING offboard guard + compact THAO TÁC + 2-pill stack + unified global search", () => {
  const batchDialogsSource = readFileSync(
    new URL("./intake-batch-dialogs.tsx", import.meta.url),
    "utf8",
  );

  // Item 1.2: WorkerTable cancel-pending opens single-entry mode only (allowScopeChoice: false), while IntakeBatchDetailDialog keeps single & batch
  assert.match(
    source,
    /const canCancelPendingRow =\s*row\.intake_confirmation_status === "PENDING"\s*&&\s*row\.can_cancel_pending_intake === true[\s\S]*?canCancelPendingRow[\s\S]*?worker-row-cancel-pending-btn/,
  );
  assert.match(source, /allowScopeChoice:\s*false/);
  assert.match(batchDialogsSource, /allowScopeChoice\?: boolean;/);
  assert.match(batchDialogsSource, /target\.allowScopeChoice !== false/);
  assert.match(batchDialogsSource, /data-testid="batch-detail-cancel-all-pending-btn"/);

  // Item 1.3: ProposeDrawer disables OFF when PENDING with Vietnamese note and handles INTAKE_PENDING_CANNOT_OFFBOARD
  assert.match(source, /disabled=\{status === "OFF" && row\?\.intake_confirmation_status === "PENDING"\}/);
  assert.match(source, /data-testid="propose-drawer-pending-offboard-note"/);
  assert.match(source, /Đợt làm việc đang chờ xác nhận — nếu NLĐ không vào làm, vui lòng dùng Hủy đợt chờ\./);
  assert.match(source, /INTAKE_PENDING_CANNOT_OFFBOARD/);

  // Item 2: ProposeDrawer keeps OFF -> ON reopen for QLDA/Admin while row buttons & dead dialogs are removed
  assert.match(source, /canActorFlexibleStatusEdit/);
  assert.doesNotMatch(source, /data-testid="worker-row-reopen-btn"/);
  assert.doesNotMatch(source, /data-testid="worker-row-offboard-btn"/);
  assert.doesNotMatch(source, /data-testid="worker-row-already-off"/);
  assert.doesNotMatch(source, /data-testid="worker-direct-reopen-dialog"/);
  assert.doesNotMatch(source, /data-testid="worker-direct-offboard-dialog"/);
  assert.match(source, /allowFlexibleReopen:\s*true/);
  assert.match(source, /Vui lòng nhập lý do khi khôi phục hoặc chỉnh sửa trạng thái nghỉ việc\./);

  // Item 3: IntakeBatchDetailDialog & WorkerTable use 2-pill vertical stack inside .statusBadgeGroup (no merged orange pill)
  assert.doesNotMatch(batchDialogsSource, /isActivePending|workerEpisodeWorkStatusLabel|!whitespace-normal/);
  assert.match(
    batchDialogsSource,
    /<StatusBadge tone=\{statusTone\} dot className="whitespace-nowrap w-fit">[\s\S]{0,300}className="whitespace-nowrap w-fit"/,
  );

  // Item 4: Tạo tài khoản rename + balanced 2-column .actionGrid pill layout
  const opsModuleCss = readFileSync(
    new URL("./worker-operations.module.css", import.meta.url),
    "utf8",
  );
  assert.match(source, /<RowActionCluster className=\{styles\.actionGrid\}>/);
  assert.match(opsModuleCss, /\.actionGrid\s*\{[\s\S]*?repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(
    opsModuleCss,
    /\.actionGrid\s*>\s*:last-child:nth-child\(odd\):not\(:only-child\)\s*\{[\s\S]*?grid-column:\s*1\s*\/\s*-1/,
  );
  assert.doesNotMatch(source, /Tạo tài khoản đăng nhập/);

  // Item 5.2: unified global search block & in_my_scope gating on Tạo tài khoản
  assert.match(source, /data-testid="worker-system-profiles-outside-list"/);
  assert.match(source, /Hồ sơ NLĐ trên hệ thống \(ngoài danh sách hiện tại\)/);
  assert.match(source, /Ngoài phạm vi quản lý/);
  assert.match(source, /item\.in_my_scope !== false/);
  assert.match(source, /profile\.in_my_scope !== false/);
});

test("PR104 Item 1.2 & 5.2 runtime: CancelPendingIntakeDialog hides batch option when allowScopeChoice=false and global masked search renders out-of-scope profile without Tạo tài khoản", async () => {
  const Module = (await import("node:module")).default;
  const path = (await import("node:path")).default;
  const ts = (await import("typescript")).default;
  const repoRoot = path.resolve(import.meta.dirname, "../../..");
  const origLoad = Module._load;
  const origTs = Module._extensions[".ts"];
  const origTsx = Module._extensions[".tsx"];
  const origFetch = globalThis.fetch;
  const origWindow = globalThis.window;

  let activeInst = null;
  const equalDeps = (a, b) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const reactShim = {
    __esModule: true,
    Fragment: "Fragment",
    createContext(defaultValue) {
      return { Provider: ({ children }) => children, _currentValue: defaultValue };
    },
    useContext(ctx) {
      return ctx?._currentValue;
    },
    useState(initial) {
      const inst = activeInst;
      const i = inst.cursor++;
      if (!inst.slots[i]) inst.slots[i] = { value: typeof initial === "function" ? initial() : initial };
      const slot = inst.slots[i];
      return [
        slot.value,
        (next) => {
          if (inst.unmounted) return;
          const v = typeof next === "function" ? next(slot.value) : next;
          if (!Object.is(v, slot.value)) {
            slot.value = v;
            inst.dirty = true;
          }
        },
      ];
    },
    useRef(initial) {
      const inst = activeInst;
      const i = inst.cursor++;
      if (!inst.slots[i]) inst.slots[i] = { current: initial };
      return inst.slots[i];
    },
    useId() {
      const inst = activeInst;
      return `id-${inst.cursor++}`;
    },
    useMemo(fn, deps) {
      const inst = activeInst;
      const i = inst.cursor++;
      const slot = inst.slots[i];
      if (slot && equalDeps(slot.deps, deps)) return slot.value;
      const value = fn();
      inst.slots[i] = { value, deps };
      return value;
    },
    useCallback(fn, deps) {
      return reactShim.useMemo(() => fn, deps);
    },
    useEffect(fn, deps) {
      const inst = activeInst;
      const i = inst.cursor++;
      const slot = inst.slots[i];
      if (!slot || !equalDeps(slot.deps, deps)) {
        inst.slots[i] = { deps, cleanup: slot?.cleanup ?? null };
        inst.pendingEffects.push(() => {
          if (inst.unmounted) return;
          if (typeof inst.slots[i].cleanup === "function") inst.slots[i].cleanup();
          inst.slots[i].cleanup = fn() || null;
          if (typeof inst.slots[i].cleanup === "function") inst.cleanups.add(inst.slots[i].cleanup);
        });
      }
    },
  };

  function collectNodes(node, out = []) {
    if (node == null || typeof node === "boolean" || typeof node === "string" || typeof node === "number") return out;
    if (Array.isArray(node)) {
      for (const item of node) collectNodes(item, out);
      return out;
    }
    out.push(node);
    if (typeof node.type === "function") {
      try {
        collectNodes(node.type(node.props ?? {}), out);
      } catch {
        // ignore nested hooks
      }
    } else if (node.props?.children !== undefined) {
      collectNodes(node.props.children, out);
    }
    return out;
  }

  function textOf(node) {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (Array.isArray(node)) return node.map(textOf).join("");
    return textOf(node.props?.children);
  }

  const req = Module.createRequire(path.join(repoRoot, "package.json"));
  const workerOpsPath = path.join(repoRoot, "src/components/direct-entry/worker-operations.tsx");
  const batchDialogsPath = path.join(repoRoot, "src/components/direct-entry/intake-batch-dialogs.tsx");
  let mountedInst = null;

  try {
    globalThis.window = {
      location: { pathname: "/direct-entry/workers", search: "?scope=managed" },
      history: { state: null, replaceState: () => {}, pushState: () => {} },
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => true,
    };
    const WORKER_OUT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.startsWith("/api/direct-entry/workers?")) {
        return Response.json({
          ok: true,
          items: [],
          scope: "managed",
          page_size: 25,
          has_more: false,
          next_cursor: null,
          authorization_date: "2026-12-12",
          summary: { total_workers: 0, project_count: 0, recruiter_count: 0 },
        });
      }
      if (u === "/api/direct-entry/worker-profiles/search" && init?.method === "POST") {
        return Response.json({
          ok: true,
          items: [
            {
              worker_id: WORKER_OUT,
              worker_code: "NLD-0000777",
              display_name: "Phạm Ngoài Phạm Vi",
              date_of_birth: "1995-03-10",
              gender: "MALE",
              phone: "09****3456",
              phone_masked: true,
              in_my_scope: false,
              national_id: null,
              national_id_masked: "001******789",
              worker_account_state: "AVAILABLE",
              episode_count: 1,
              matched_via: "NAME",
            },
          ],
          total: 1,
          page_size: 25,
          offset: 0,
        });
      }
      return Response.json({ ok: false }, { status: 404 });
    };

    const makeStub = (name) => function Stub(props) { return { type: name, props, key: null }; };
    Module._load = function patchedLoad(request, parent, isMain) {
      if (request === "react") return { ...reactShim, default: reactShim };
      if (request === "react/jsx-runtime") {
        return {
          __esModule: true,
          Fragment: "Fragment",
          jsx(type, props, key) { return { type, props, key: key ?? null }; },
          jsxs(type, props, key) { return { type, props, key: key ?? null }; },
        };
      }
      if (request === "next/link") {
        return { __esModule: true, default: function Link({ href, children, ...rest }) { return { type: "a", props: { href, ...rest, children }, key: null }; } };
      }
      if (request === "next/navigation") {
        return {
          __esModule: true,
          useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
          usePathname: () => "/direct-entry/workers",
          useSearchParams: () => new URLSearchParams(),
        };
      }
      if (request === "lucide-react") {
        return new Proxy({}, { get: (_, prop) => (prop === "__esModule" ? true : makeStub(String(prop))) });
      }
      if (request === "radix-ui") {
        const Wrap = (name) => function RadixWrap(props) { return { type: name, props, key: null }; };
        return {
          __esModule: true,
          Dialog: { Root: Wrap("DialogRoot"), Portal: Wrap("DialogPortal"), Overlay: Wrap("DialogOverlay"), Content: Wrap("DialogContent"), Title: Wrap("DialogTitle"), Description: Wrap("DialogDescription"), Close: Wrap("DialogClose") },
        };
      }
      if (request.endsWith(".css")) return new Proxy({}, { get: (_, k) => String(k) });
      const notifyErrors = [];
      if (request === "@/components/ui/notify-provider") {
        return { __esModule: true, useNotify: () => ({ success: () => {}, warning: () => {}, error: (e) => notifyErrors.push(e) }) };
      }
      if (request === "@/components/ui/badge") {
        return {
          __esModule: true,
          StatusBadge: function StatusBadge(props) { return { type: "span", props: { "data-testid": props.dataTestId, children: props.children }, key: null }; },
          submissionStateBadgeProps: () => ({ label: "Đã gửi", tone: "success" }),
        };
      }
      if (request === "@/components/ui/button") {
        return { __esModule: true, buttonClasses: () => "btn" };
      }
      if (request.startsWith("@/components/direct-entry/") && !request.endsWith("intake-batch-dialogs")) {
        return new Proxy({}, { get: (_, prop) => (prop === "__esModule" ? true : makeStub(String(prop))) });
      }
      if (request.startsWith("@/components/ui/")) {
        return new Proxy({}, { get: (_, prop) => (prop === "__esModule" ? true : makeStub(String(prop))) });
      }
      if (request.startsWith("@/")) {
        return origLoad.call(this, path.join(repoRoot, "src", request.slice(2)), parent, isMain);
      }
      return origLoad.call(this, request, parent, isMain);
    };
    for (const ext of [".ts", ".tsx"]) {
      Module._extensions[ext] = (mod, filename) => {
        const compiled = ts.transpileModule(readFileSync(filename, "utf8"), {
          fileName: filename,
          compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true, allowImportingTsExtensions: true },
        });
        mod._compile(compiled.outputText, filename);
      };
    }

    // 1. CancelPendingIntakeDialog with allowScopeChoice=false hides cancel-pending-scope-batch
    delete req.cache[batchDialogsPath];
    const { CancelPendingIntakeDialog } = req(batchDialogsPath);
    const dialogInst = { cursor: 0, slots: [], dirty: false, unmounted: false, pendingEffects: [], cleanups: new Set(), tree: null };
    activeInst = dialogInst;
    dialogInst.tree = CancelPendingIntakeDialog({
      target: {
        submissionId: "11111111-1111-4111-8111-111111111111",
        entryId: "22222222-2222-4222-8222-222222222222",
        workerName: "Nguyễn A",
        pendingCountInBatch: 3,
        siblingPendingCount: 2,
        defaultMode: "single",
        allowScopeChoice: false,
      },
      onClose: () => {},
      onCancelled: () => {},
    });
    while (typeof dialogInst.tree?.type === "function") {
      dialogInst.tree = dialogInst.tree.type(dialogInst.tree.props ?? {});
    }
    activeInst = null;
    const dialogNodes = collectNodes(dialogInst.tree);
    assert.ok(
      dialogNodes.find((n) => n.props?.["data-testid"] === "cancel-pending-intake-dialog"),
      "Expected CancelPendingIntakeDialog body to render",
    );
    assert.equal(
      dialogNodes.find((n) => n.props?.["data-testid"] === "cancel-pending-scope-batch"),
      undefined,
      "WorkerTable single-entry cancel must NOT render whole-batch option",
    );

    // 2. Unified global search renders out-of-scope profile with masked CCCD/phone & hides Tạo tài khoản
    delete req.cache[workerOpsPath];
    const { WorkerOperations } = req(workerOpsPath);
    const inst = { cursor: 0, slots: [], dirty: false, unmounted: false, pendingEffects: [], cleanups: new Set(), tree: null };
    mountedInst = inst;
    const render = () => {
      inst.cursor = 0;
      inst.dirty = false;
      activeInst = inst;
      try {
        inst.tree = WorkerOperations({
          allowedTabs: ["managed"],
          canReadCatalog: false,
          workerPortalEnabled: true,
          initialScope: "managed",
        });
      } finally {
        activeInst = null;
      }
    };
    const flush = async () => {
      for (let i = 0; i < 6; i += 1) {
        while (!inst.unmounted) {
          if (inst.dirty) render();
          const effects = inst.pendingEffects.splice(0);
          if (effects.length === 0) break;
          for (const eff of effects) eff();
        }
        if (inst.dirty && !inst.unmounted) render();
        await new Promise((r) => setImmediate(r));
      }
    };
    render();
    await flush();
    const searchInput = collectNodes(inst.tree).find((n) => n.type === "input" && n.props?.type === "search");
    searchInput.props.onChange({ target: { value: "Phạm" } });
    await flush();

    const outsideBlock = collectNodes(inst.tree).find((n) => n.props?.["data-testid"] === "worker-system-profiles-outside-list");
    assert.ok(outsideBlock, "Expected global system profile block outside current list");
    const blockText = textOf(outsideBlock);
    assert.match(blockText, /Phạm Ngoài Phạm Vi/);
    assert.match(blockText, /NLD-0000777/);
    assert.match(blockText, /Năm sinh: 1995/);
    assert.match(blockText, /001\*\*\*\*\*\*789/);
    assert.match(blockText, /09\*\*\*\*3456/);
    assert.match(blockText, /Ngoài phạm vi quản lý/);
    assert.ok(collectNodes(outsideBlock).find((n) => n.props?.["data-testid"] === "system-profile-detail-NLD-0000777"));
    const attachCta = collectNodes(outsideBlock).find((n) => n.props?.["data-testid"] === "system-profile-attach-NLD-0000777");
    assert.equal(attachCta?.props?.href, `/direct-entry?worker_id=${WORKER_OUT}`);
    assert.equal(
      collectNodes(outsideBlock).find((n) => n.props?.["data-testid"] === "system-profile-provision-NLD-0000777"),
      undefined,
      "Must hide Tạo tài khoản when in_my_scope === false",
    );

    // 3. ProposeDrawer 0-KPI TEMPORARY_LOAN locked vs unlocked states & LOAN_ZERO_KPI_RECRUITER_LOCKED error mapping
    const { ProposeDrawer } = req(workerOpsPath);
    const ENTRY_LOCKED = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const ENTRY_UNLOCKED = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const REC_A = "11111111-1111-4111-8111-111111111111";
    const REC_B = "22222222-2222-4222-8222-222222222222";
    const fakeDrawerCatalog = {
      effective_date: "2026-12-12",
      projects: [{ project_id: "PRJ_A", display_name: "Dự án A" }],
      recruiters: [
        { recruiter_id: REC_A, label: "Tuyển A", display_name: "Tuyển A", provider_type: "hrp", personnel_code: "tuyena" },
        { recruiter_id: REC_B, label: "Tuyển B", display_name: "Tuyển B", provider_type: "hrp", personnel_code: "tuyenb" },
      ],
      labor_types: [{ labor_type_key: "TEMPORARY", display_name: "Thời vụ", active: true, sort_order: 1 }],
      collaborators: [{ collaborator_id: "CTV_1", display_name: "CTV Một", active: true }],
      banks: [],
    };
    const makeDrawerRow = (overrides) => ({
      entry_id: ENTRY_LOCKED,
      project_id: "PRJ_A",
      project_display: "Dự án A",
      first_work_date: "2026-12-01",
      employee_code: "hrp-2612-000100",
      display_name: "Nguyễn Văn A",
      labor_type: "TEMPORARY",
      labor_type_display: "Thời vụ",
      employment_status: "ON",
      recruiter_id: REC_A,
      recruiter_display: "Tuyển A",
      provider_type: "hrp",
      collaborator_id: "CTV_1",
      collaborator_display_name: "CTV Một",
      assignment_kind: "TEMPORARY_LOAN",
      loan_counts_for_recruitment_kpi: false,
      is_project_manager: true,
      allowed_actions: { direct_edit: true, propose_change: true },
      payment: null,
      pending_request: null,
      last_decision: null,
      ...overrides,
    });
    const prevFetchOps = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u.startsWith("/api/direct-entry/entries/") && (!init?.method || init.method === "GET")) {
        return Response.json({
          entry: {
            version: 2,
            project_id: "PRJ_A",
            first_work_date: "2026-12-01",
            employee_code: "hrp-2612-000100",
            recruiter_id: REC_A,
            collaborator_id: "CTV_1",
            collaborator_display_name: "CTV Một",
            labor_type: "TEMPORARY",
            labor_type_display: "Thời vụ",
            provider_type: "hrp",
            cccd_locked: true,
            worker_details: {
              display_name: "Nguyễn Văn A",
              phone: { state: "provided", value: "0912345678" },
              date_of_birth: { state: "provided", value: "1995-01-01" },
              gender: { state: "provided", value: "MALE" },
              national_id: { state: "provided", value: "001095000111" },
              address: { state: "provided", value: "Hà Nội" },
              national_id_issued_at: { state: "provided", value: "2021-01-01" },
              national_id_issued_place: { state: "provided", value: "Cục QLHC" },
            },
            employment_status: { status: "ON", effective_date: "2026-12-01" },
            payment: { state: "omitted", account_number: null, bank_id: null, bank_name: null, account_holder_name: null },
            documents: [],
          },
        });
      }
      if (u.endsWith("/privileged-edit") && init?.method === "POST") {
        return Response.json(
          { ok: false, code: "LOAN_ZERO_KPI_RECRUITER_LOCKED", message: "Locked" },
          { status: 400 },
        );
      }
      if (u === "/api/direct-entry/change-requests" && init?.method === "POST") {
        return Response.json(
          { ok: false, code: "LOAN_ZERO_KPI_RECRUITER_LOCKED", message: "Locked" },
          { status: 400 },
        );
      }
      return prevFetchOps(url, init);
    };

    const mountDrawer = async (props) => {
      const dInst = { cursor: 0, slots: [], dirty: false, unmounted: false, pendingEffects: [], cleanups: new Set(), tree: null };
      const renderDrawer = () => {
        dInst.cursor = 0;
        dInst.dirty = false;
        activeInst = dInst;
        try {
          dInst.tree = ProposeDrawer(props);
        } finally {
          activeInst = null;
        }
      };
      const flushDrawer = async () => {
        for (let i = 0; i < 6; i += 1) {
          while (!dInst.unmounted) {
            if (dInst.dirty) renderDrawer();
            const effects = dInst.pendingEffects.splice(0);
            if (effects.length === 0) break;
            for (const eff of effects) eff();
          }
          if (dInst.dirty && !dInst.unmounted) renderDrawer();
          await new Promise((r) => setImmediate(r));
        }
      };
      renderDrawer();
      await flushDrawer();
      return { dInst, flushDrawer };
    };

    // 3a. Locked state (TEMPORARY_LOAN + loan_counts_for_recruitment_kpi === false)
    const lockedDrawer = await mountDrawer({
      row: makeDrawerRow({ assignment_kind: "TEMPORARY_LOAN", loan_counts_for_recruitment_kpi: false }),
      mode: "correction",
      actor: null,
      openerRef: { current: null },
      catalogDenied: false,
      catalogFor: () => fakeDrawerCatalog,
      ensureCatalog: async () => fakeDrawerCatalog,
      onOpenChange: () => {},
      onDone: () => {},
      onConflict: () => {},
    });
    const lockedNodes = collectNodes(lockedDrawer.dInst.tree);
    assert.equal(
      lockedNodes.find((n) => n.props?.id === "worker-recruiter")?.props?.disabled,
      true,
      "#worker-recruiter must be disabled for 0-KPI TEMPORARY_LOAN",
    );
    assert.equal(
      lockedNodes.find((n) => n.props?.id === "worker-collaborator")?.props?.disabled,
      true,
      "#worker-collaborator must be disabled for 0-KPI TEMPORARY_LOAN",
    );
    assert.ok(
      lockedNodes.find((n) => n.props?.["data-testid"] === "worker-edit-loan-locked-recruiter-hint"),
      "Locked hint must render for 0-KPI TEMPORARY_LOAN",
    );

    // Privileged-edit submit returning LOAN_ZERO_KPI_RECRUITER_LOCKED displays Vietnamese error
    lockedNodes.find((n) => n.props?.id === "worker-display-name").props.onChange({
      target: { value: "Nguyễn Văn B" },
    });
    await lockedDrawer.flushDrawer();
    await collectNodes(lockedDrawer.dInst.tree)
      .find((n) => n.type === "form")
      .props.onSubmit({ preventDefault() {} });
    await lockedDrawer.flushDrawer();
    assert.ok(
      textOf(lockedDrawer.dInst.tree).includes(
        "Đợt điều động tăng cường không tính công tuyển dụng (0 công) bắt buộc giữ nguyên người tuyển gốc từ dự án chính.",
      ),
    );
    lockedDrawer.dInst.unmounted = true;
    for (const c of [...lockedDrawer.dInst.cleanups]) c();

    // 3b. Unlocked state (+1 KPI TEMPORARY_LOAN) + change-request LOAN_ZERO_KPI_RECRUITER_LOCKED error mapping
    const unlockedDrawer = await mountDrawer({
      row: makeDrawerRow({
        entry_id: ENTRY_UNLOCKED,
        assignment_kind: "TEMPORARY_LOAN",
        loan_counts_for_recruitment_kpi: true,
        collaborator_id: null,
        collaborator_display_name: null,
      }),
      mode: "proposal",
      actor: null,
      openerRef: { current: null },
      catalogDenied: false,
      catalogFor: () => fakeDrawerCatalog,
      ensureCatalog: async () => fakeDrawerCatalog,
      onOpenChange: () => {},
      onDone: () => {},
      onConflict: () => {},
    });
    const unlockedNodes = collectNodes(unlockedDrawer.dInst.tree);
    assert.equal(
      unlockedNodes.find((n) => n.props?.id === "worker-recruiter")?.props?.disabled,
      false,
      "#worker-recruiter must be enabled for +1 KPI TEMPORARY_LOAN",
    );
    assert.equal(
      unlockedNodes.find((n) => n.props?.id === "worker-collaborator")?.props?.disabled,
      false,
      "#worker-collaborator must be enabled for +1 KPI HRP TEMPORARY_LOAN",
    );
    assert.equal(
      unlockedNodes.find((n) => n.props?.["data-testid"] === "worker-edit-loan-locked-recruiter-hint"),
      undefined,
      "Locked hint must NOT render for +1 KPI TEMPORARY_LOAN",
    );
    unlockedNodes.find((n) => n.props?.id === "worker-recruiter").props.onChange({
      target: { value: REC_B },
    });
    await unlockedDrawer.flushDrawer();
    await collectNodes(unlockedDrawer.dInst.tree)
      .find((n) => n.type === "form")
      .props.onSubmit({ preventDefault() {} });
    await unlockedDrawer.flushDrawer();
    assert.ok(
      textOf(unlockedDrawer.dInst.tree).includes(
        "Đợt điều động tăng cường không tính công tuyển dụng (0 công) bắt buộc giữ nguyên người tuyển gốc từ dự án chính.",
      ),
    );
    unlockedDrawer.dInst.unmounted = true;
    for (const c of [...unlockedDrawer.dInst.cleanups]) c();
  } finally {
    if (mountedInst) {
      mountedInst.unmounted = true;
      for (const cleanup of [...mountedInst.cleanups]) cleanup();
    }
    delete req.cache[workerOpsPath];
    delete req.cache[batchDialogsPath];
    Module._load = origLoad;
    Module._extensions[".ts"] = origTs;
    Module._extensions[".tsx"] = origTsx;
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});

test("PR #132 Borrowed CCCD: WorkerOperations renders Mượn CCCD badge on worker rows, wires single Đang mượn CCCD filter toggle, and has zero borrowed_reason", () => {
  assert.doesNotMatch(source, /borrowed_reason/);
  assert.match(source, /data-testid="worker-row-borrowed-cccd-badge"/);
  assert.match(source, /formatBorrowedCccdBadge\(/);
  assert.match(source, /data-testid="worker-filter-borrowed-id-only"/);
  assert.match(source, /<span>Đang mượn CCCD<\/span>/);
  assert.match(source, /borrowed_id_only=true/);
  assert.match(source, /toggleBorrowedIdOnly/);
  assert.match(source, /setBorrowedIdOnly\(false\)/);
  assert.match(source, /!borrowedIdOnly &&/);
  assert.match(
    source,
    /Tìm theo tên NLĐ, tên\/CCCD người cho mượn, mã NLD-\/hrp-, SĐT hoặc CCCD\.\.\./,
  );
});

test("PR #165 Worker Account Filter & Provision Dialog: WorkerOperations wires Đã có tài khoản (App Việc làm) filter & credentials popup", () => {
  assert.match(source, /data-testid="worker-filter-has-worker-account-only"/);
  assert.match(source, /<span>Đã có tài khoản \(App Việc làm\)<\/span>/);
  assert.match(source, /has_worker_account_only=true/);
  assert.match(source, /toggleHasWorkerAccountOnly/);
  assert.match(source, /setHasWorkerAccountOnly\(false\)/);
  assert.match(source, /!hasWorkerAccountOnly &&/);
  assert.match(source, /<WorkerAccountProvisionDialog/);
});

test("PR #156 Permanent > 90d audit: WorkerOperations mounts PermanentOver90dAuditDialog strictly for Admin/BoD", () => {
  const auditDialogSource = readFileSync(
    new URL("./permanent-over-90d-audit-dialog.tsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /canAuditPermanentOver90dWorkers\(projection\)/);
  assert.match(page, /canAuditPermanentOver90d=\{projection !== null && canAuditPermanentOver90dWorkers\(projection\)\}/);
  assert.match(source, /canAuditPermanentOver90d = false/);
  assert.match(source, /canAuditPermanentOver90d &&[\s\S]{0,400}data-testid="worker-permanent-over-90d-audit-btn"/);
  assert.match(source, /canAuditPermanentOver90d \? \([\s\S]{0,80}<PermanentOver90dAuditDialog/);
  assert.match(auditDialogSource, /\/api\/direct-entry\/workers\/permanent-over-90d/);
  assert.match(auditDialogSource, /data-testid="worker-permanent-over-90d-dialog"/);
  assert.match(auditDialogSource, /data-testid="worker-permanent-over-90d-submit"/);
  assert.match(auditDialogSource, /suppress_crm: suppressCrm/);
  assert.match(auditDialogSource, /Không đẩy sang CRM tuyển lại/);
});
