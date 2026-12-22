import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const component = readFileSync(new URL("./worker-intake-two-step.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("./worker-intake-two-step.module.css", import.meta.url), "utf8");
const live = readFileSync(new URL("./direct-entry-live.tsx", import.meta.url), "utf8");
const shell = readFileSync(new URL("./direct-entry-shell.tsx", import.meta.url), "utf8");
const sessionBootstrap = readFileSync(new URL("../../lib/direct-entry/session-bootstrap.ts", import.meta.url), "utf8");

test("client boundary, zero server-only, zero console logs, zero native date inputs", () => {
  assert.ok(component.includes('"use client"'));
  assert.equal(component.includes("server-only"), false);
  assert.doesNotMatch(component, /console\.(?:log|warn|error|info)\(/);
  assert.doesNotMatch(component, /type="date"/);
  assert.match(component, /<VnDateField/);
});

test("AT-01: Unified Step-1 single search box with 12-digit CCCD auto-lookup, fuzzy search routing, QR camera & capture=environment fallback", () => {
  assert.match(component, /Tìm hồ sơ NLĐ/);
  assert.match(component, /resolveStep1SearchAction/);
  assert.match(component, /data-testid="intake-cccd-input"/);
  assert.match(component, /data-testid="intake-cccd-lookup-btn"/);
  assert.match(component, /Tìm kiếm/);
  // Merged into ONE search box (no second person-picker input)
  assert.doesNotMatch(component, /data-testid="intake-person-search-input"/);
  assert.doesNotMatch(component, /data-testid="intake-person-search-btn"/);
  // 0-match prompt never unlocks create without explicit 200 OK NOT_FOUND on 12-digit CCCD
  assert.match(
    component,
    /Không tìm thấy hồ sơ phù hợp\. Nhập đủ 12 số CCCD hoặc quét QR để tra cứu và tạo hồ sơ mới\./,
  );
  assert.match(component, /Quét QR CCCD/);
  assert.match(component, /accept="image\/\*"/);
  assert.match(component, /capture="environment"/);
  assert.match(component, /BarcodeDetector/);
  assert.match(component, /import jsQR from "jsqr"/);
  assert.match(component, /decodeCccdQrText/);
  assert.match(component, /QR_UNREADABLE_MESSAGE/);
});

test("Status badge colors (ON=green, OFF=gray, UNCONFIRMED=amber), dark-mode semantic tokens, and formatVnDate usage", () => {
  assert.match(component, /if \(normalized === "ON"\) return styles\.badgeSuccess;/);
  assert.match(
    component,
    /if \(normalized === "UNCONFIRMED" \|\| normalized === "PENDING"\) return styles\.badgeWarning;/,
  );
  assert.match(component, /import \{ formatVnDate \} from "@\/lib\/vn-date-format"/);
  assert.doesNotMatch(component, /formatDateToDDMM/);
  assert.match(css, /--status-success-text/);
  assert.match(css, /--semantic-success/);
  assert.match(css, /@media \(prefers-color-scheme: dark\)/);
});

test("AT-02: EXISTING_PROFILE shows full unmasked CCCD, inline edit with readOnly/disabled CCCD, and no reset lookup buttons", () => {
  assert.match(component, /data-testid="intake-existing-profile-card"/);
  assert.match(
    component,
    /lookupState\.profile\.national_id \?\?\s*lookupState\.profile\.national_id_masked/,
  );
  assert.match(component, /Dùng hồ sơ này/);
  assert.match(component, /Sửa thông tin cá nhân/);
  assert.doesNotMatch(component, /Đổi số tìm kiếm/);
  assert.doesNotMatch(component, /intake-reset-lookup-btn/);
  assert.doesNotMatch(component, /handleResetLookup/);
  assert.match(component, /data-testid="intake-inline-edit-cccd-readonly"/);
  assert.match(component, /readOnly\s+disabled\s+data-testid="intake-inline-edit-cccd-readonly"/);
  assert.match(component, /updateWorkerProfileIntake\(/);
  assert.match(component, /VERSION_CONFLICT/);
});

test("Req 4 Step 1: aligned search row (1440px & 390px single row, <340px wrap), hint below row, both QR paths, and immediate stale-result invalidation", () => {
  assert.match(
    component,
    /<label[^>]*htmlFor="intake-cccd-input"[^>]*>[\s\S]*?Tìm hồ sơ NLĐ[\s\S]*?<\/label>\s*<div className=\{styles\.lookupRow\}>[\s\S]*?data-testid="intake-cccd-input"[\s\S]*?data-testid="intake-cccd-lookup-btn"[\s\S]*?<\/div>\s*<span className=\{styles\.fieldHint\}>/,
  );
  assert.match(
    css,
    /\.lookupRow\s*\{[\s\S]*?display:\s*grid;[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s*auto;[\s\S]*?align-items:\s*stretch;/,
  );
  assert.match(
    css,
    /\.lookupControl\s*\{[\s\S]*?height:\s*44px;[\s\S]*?min-height:\s*44px;[\s\S]*?box-sizing:\s*border-box;[\s\S]*?margin:\s*0;/,
  );
  const mobileMediaStart = css.indexOf("@media (max-width: 767px)");
  const ultraNarrowStart = css.indexOf("@media (max-width: 340px)");
  assert.ok(mobileMediaStart !== -1 && ultraNarrowStart > mobileMediaStart);
  const mobileMediaOnly = css.slice(mobileMediaStart, ultraNarrowStart);
  assert.doesNotMatch(mobileMediaOnly, /\.lookupRow\s*\{/);
  const ultraNarrowMedia = css.slice(ultraNarrowStart);
  assert.match(ultraNarrowMedia, /\.lookupRow\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\);/);

  // AbortController + sequence guard + immediate invalidation on unifiedQuery change
  assert.match(component, /searchAbortRef/);
  assert.match(component, /searchSeqRef/);
  assert.match(component, /signal:\s*controller\.signal/);
  assert.match(
    component,
    /handleUnifiedInputChange[\s\S]*?cancelInFlightSearch\(\);\s*lookupController\.cancel\(\);[\s\S]*?setSearchResults\(null\);[\s\S]*?setSearchError\(null\);[\s\S]*?setCollision\(null\);[\s\S]*?setInlineEditOpen\(false\);[\s\S]*?setInlineEditError\(null\);[\s\S]*?setInlineEditMessage\(""\);[\s\S]*?setStep1Error\(null\);[\s\S]*?setQrMessage\(null\);/,
  );
  assert.match(
    component,
    /handleUnifiedInputChange[\s\S]*?selectedProfile:\s*null,\s*step1JustCreated:\s*false,\s*step1Indeterminate:\s*false,/,
  );

  // Both QR paths route through applyDecodedQrRaw -> runCccdLookup (preserving leading 0)
  assert.match(component, /handleQrImageSelected[\s\S]*?applyDecodedQrRaw\(rawText\)/);
  assert.match(component, /startCameraScan[\s\S]*?applyDecodedQrRaw\(found\)/);
  assert.match(component, /applyDecodedQrRaw[\s\S]*?runCccdLookup\(qr\.national_id\)/);

  // Part 3: QR camera preview preserves intrinsic landscape & portrait aspect ratio inside centered bounded stage
  assert.match(
    css,
    /\.cameraStage\s*\{[\s\S]*?display:\s*flex;[\s\S]*?align-items:\s*center;[\s\S]*?justify-content:\s*center;[\s\S]*?width:\s*100%;[\s\S]*?max-width:\s*480px;[\s\S]*?margin:\s*0 auto;/,
  );
  assert.match(
    css,
    /\.cameraVideo\s*\{[\s\S]*?display:\s*block;[\s\S]*?width:\s*auto;[\s\S]*?max-width:\s*100%;[\s\S]*?height:\s*auto;[\s\S]*?max-height:\s*min\(60vh,\s*420px\);[\s\S]*?object-fit:\s*contain;/,
  );
  assert.doesNotMatch(css, /object-fit:\s*cover/);
  assert.match(
    component,
    /<div className=\{styles\.cameraStage\} data-testid="intake-qr-camera-stage">\s*<video[\s\S]*?ref=\{videoRef\}[\s\S]*?className=\{styles\.cameraVideo\}[\s\S]*?data-testid="intake-qr-camera-video"/,
  );
});

test("Req 3 & Item 7 Step 2: searchable CatalogFilterCombobox for project/recruiter/CTV with HRP-first gating, source-switch clearing, no-UUID keywords, and exact payload", () => {
  assert.doesNotMatch(component, /selfRecruiterSuggestion/);
  assert.doesNotMatch(component, /selfHrpRecruiterId/);
  assert.match(component, /from "@\/components\/ui\/catalog-filter-combobox"/);
  assert.match(component, /data-testid="intake-step2-provider"/);
  assert.match(component, /dataTestId="intake-step2-project"/);
  assert.match(component, /dataTestId="intake-step2-recruiter"/);
  assert.match(component, /dataTestId="intake-step2-collaborator"/);

  // Combobox configuration & placeholders for each provider_type
  assert.match(component, /Gõ tên hoặc mã dự án\.\.\./);
  assert.match(component, /Chọn nguồn tuyển trước/);
  assert.match(component, /Gõ tên, mã hoặc login nhân viên \$\{shortName\}\.\.\./);
  assert.match(component, /Gõ tìm tên hoặc mã Vendor\.\.\./);
  assert.match(component, /Gõ tìm nhân viên \$\{shortName\} phụ trách\.\.\./);
  assert.match(component, /Gõ tên hoặc mã CTV\.\.\./);
  assert.match(component, /searchOptionId=\{false\}/);
  assert.match(component, /collaborator_id:\s*value === "" \? "" : curr\.step2Form\.collaborator_id/);

  // CTV combobox strictly gated on recruiter_id (HRP-first rule) & 0-KPI loan lock
  assert.match(
    component,
    /dataTestId="intake-step2-collaborator"[\s\S]*?disabled=\{\s*step2Busy \|\|\s*isZeroKpiLoanRecruiterLocked \|\|\s*!draft\.step2Form\.recruiter_id\s*\}/,
  );
  assert.match(
    component,
    /!draft\.step2Form\.recruiter_id\s*\?\s*`Chọn nhân viên \$\{shortName\} phụ trách trước`\s*:\s*"Gõ tên hoặc mã CTV\.\.\."/,
  );

  // Source-switch clearing rules
  assert.match(
    component,
    /prevProvider === "hrp" \|\| prevProvider === "ctv"/,
  );
  assert.match(
    component,
    /nextProvider === "ctv" && prevProvider === "ctv"\s*\?\s*curr\.step2Form\.collaborator_id\s*:\s*""/,
  );

  // Validation messages & untouched payload + await onSaved?.()
  assert.match(component, /Vui lòng chọn Nguồn tuyển \(\$\{shortName\} \/ Vendor \/ CTV\)\./);
  assert.match(component, /Vui lòng chọn nhân viên \$\{shortName\} phụ trách trước\./);
  assert.match(component, /Vui lòng chọn Người tuyển \/ Vendor\./);
  assert.match(component, /Vui lòng chọn Cộng tác viên \(CTV\)\./);
  assert.match(component, /recruiter_id:\s*f2\.recruiter_id/);
  assert.match(component, /f2\.provider_type === "ctv" \? \{ collaborator_id: f2\.collaborator_id \} : \{\}/);
  assert.match(component, /await onSaved\?\.\(\);/);
});

test("AT-04, AT-05, AT-07, AT-11: create gated strictly on NOT_FOUND, reconciliation blocks create, error never fakes NOT_FOUND, collision comparison", () => {
  // Create form rendered strictly when lookupState.kind === "not_found"
  assert.match(component, /lookupState\.kind === "not_found" && !collision/);
  assert.match(component, /if \(step1Busy \|\| lookupState\.kind !== "not_found"\) return;/);
  assert.match(component, /Đã lưu hồ sơ\. Chưa vào dự án\./);
  assert.match(component, /Tiếp tục chọn dự án/);
  assert.match(component, /Để sau/);

  // AT-05: NEEDS_RECONCILIATION blocks create, gates review-holds CTA by authority, and omits retired duplicate report link
  assert.match(component, /canManageReviewHolds\?: boolean;/);
  assert.match(component, /canManageReviewHolds = false,/);
  assert.match(component, /lookupState\.kind === "needs_reconciliation"/);
  assert.match(component, /Cần đối chiếu hồ sơ/);
  assert.match(
    component,
    /\{!canManageReviewHolds && \(\s*<span data-testid="intake-reconciliation-guidance">\s*Liên hệ người có quyền đối chiếu để xử lý hồ sơ này\.\s*<\/span>\s*\)\}/,
  );
  assert.match(
    component,
    /\{canManageReviewHolds && \(\s*<div className=\{styles\.actionRow\}>\s*<Link\s+href="\/direct-entry\/workers\?tab=review-holds"\s+className=\{styles\.primaryBtn\}\s+data-testid="intake-reconciliation-holds-link"\s*>/,
  );
  assert.doesNotMatch(component, /\/dashboard\?tab=duplicate-cccd/);

  // AT-07: Lookup failure displays "Chưa kiểm tra được CCCD" + re-login on 401
  assert.match(component, /Chưa kiểm tra được CCCD/);
  assert.match(component, /lookupState\.error\.requiresReauth/);
  assert.match(component, /Đăng nhập lại/);

  // AT-11: Concurrent create collision keeps typed form side-by-side + "Dùng hồ sơ này"
  assert.match(component, /data-testid="intake-duplicate-collision"/);
  assert.match(component, /DUPLICATE_CCCD_MESSAGE/);
  assert.match(component, /Thông tin bạn vừa nhập/);
  assert.match(component, /Hồ sơ hiện có/);
  assert.match(component, /data-testid="intake-collision-use-existing-btn"/);
});

test("AT-08, AT-09, AT-12..14, S3-01: Unified person search results, Step 2 attach, post-attach uploads, pending transfer, duplicate episode, draft/beforeunload & idempotency retry", () => {
  // Unified Step-1 search results list
  assert.match(component, /searchWorkerProfiles\(/);
  assert.match(component, /data-testid="intake-person-search-results"/);

  // Entrypoints: initialProjectId & initialWorkerId
  assert.match(component, /initialProjectId\?: string/);
  assert.match(component, /initialWorkerId\?: string/);
  assert.match(component, /getWorkerProfileById\(\{\s*workerId: initialWorkerId/);

  // Step 2 controls & separate idempotency prefix
  assert.match(component, /prefix: "step1"/);
  assert.match(component, /prefix: "step2"/);
  assert.match(component, /Lưu nháp/);
  assert.match(component, /Gửi chính thức/);
  assert.match(component, /submitAttachProject\("DRAFT"\)/);
  assert.match(component, /submitAttachProject\("SUBMITTED"\)/);

  // Post-attach upload reuse via FormSaveUploadJobManager
  assert.match(component, /getDefaultFormSaveUploadJobManager/);
  assert.match(component, /uploadManager\.startPostSaveUploadJob\(/);
  assert.match(component, /<FormDocumentUploadSlot/);

  // S3-01 pending transfer notice & AT-08 post-save links
  assert.match(component, /Đang làm · Chờ xác nhận/);
  assert.match(component, /conflicting_episode\?\.project_name/);
  assert.match(component, /Xem đợt làm việc/);
  assert.match(component, /Thêm người khác/);
  assert.match(component, /buildWorkerEpisodeLink\(/);

  // AT-09 existing episode block
  assert.match(component, /data-testid="intake-existing-episode"/);
  assert.match(component, /step2Outcome\.result\.visible && step2Outcome\.result\.entry_id/);
  assert.match(component, /Xem đợt làm việc đã có/);

  // AT-12..14 sessionStorage draft + beforeunload + indeterminate replay
  assert.match(component, /loadWorkerIntakeDraft\(/);
  assert.match(component, /saveWorkerIntakeDraft\(/);
  assert.match(component, /hasUnsavedWorkerIntakeDraft\(/);
  assert.match(component, /window\.addEventListener\("beforeunload"/);
  assert.match(component, /Đang kiểm tra kết quả lưu/);
  assert.match(component, /data-testid="intake-step1-retry-btn"/);
  assert.match(component, /data-testid="intake-step2-retry-btn"/);
});

test("Responsive Desktop & Mobile <768px styling: sticky bottom bar with safe-area-inset-bottom and flex-wrap badges", () => {
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /\.stickyBar\s*\{[\s\S]*?position:\s*sticky/);
  assert.match(css, /\.badgeRow\s*\{[\s\S]*?flex-wrap:\s*wrap/);
  assert.match(css, /@media\s*\(max-width:\s*767px\)/);
  assert.match(css, /\.legacyWorkspaceHidden\s*\{[\s\S]*?display:\s*none/);
});

test("Shell & live wiring mounts WorkerIntakeTwoStep as default two-step mode and wires WorkerProfileExcelImportDialog", () => {
  assert.match(sessionBootstrap, /can_manage_worker_review_holds:\s*canManageWorkerReviewHolds\(result\.actor\.actor\)/);

  assert.match(shell, /initialProjectId\?: string;\s*initialWorkerId\?: string;\s*initialRecruiterId\?: string;/);
  assert.match(shell, /canManageReviewHolds\?: boolean;/);
  assert.match(shell, /<DirectEntryLive[\s\S]*?initialProjectId=\{initialProjectId\}[\s\S]*?initialWorkerId=\{initialWorkerId\}[\s\S]*?initialRecruiterId=\{initialRecruiterId\}[\s\S]*?canManageReviewHolds=\{canManageReviewHolds\}/);

  assert.match(live, /actor\.can_manage_worker_review_holds === true/);
  assert.doesNotMatch(live, /canManageWorkerReviewHolds\(/);
  assert.match(live, /effectiveCanManageReviewHolds/);
  assert.match(live, /const \[workspaceMode, setWorkspaceMode\] = useState<"two-step" \| "legacy">\("two-step"\)/);
  assert.match(live, /const excelCatalogFor = useCallback\(\s*\(date: string\) => catalogs\[date\] \?\? currentCatalog \?\? undefined,\s*\[catalogs, currentCatalog\],?\s*\)/);
  assert.match(live, /<WorkerIntakeTwoStep[\s\S]*?canManageReviewHolds=\{effectiveCanManageReviewHolds\}[\s\S]*?initialProjectId=\{initialProjectId\}[\s\S]*?initialWorkerId=\{initialWorkerId\}[\s\S]*?initialRecruiterId=\{initialRecruiterId\}[\s\S]*?onSaved=\{handleWorkerIntakeSaved\}[\s\S]*?onRefreshSession=\{refreshSessionCapabilities\}/);
  assert.match(
    component,
    /data\.status === "NEEDS_RECONCILIATION"[\s\S]*?await onRefreshSession\?\.\(\);[\s\S]*?if \(lookupRunSeqRef\.current !== runSeq\) return;/,
  );
  assert.match(live, /<WorkerProfileExcelImportDialog[\s\S]*?open=\{excelImportOpen\}[\s\S]*?onOpenChange=\{setExcelImportOpen\}[\s\S]*?referenceDate=\{today\}[\s\S]*?ensureCatalog=\{ensureCatalog\}[\s\S]*?catalogFor=\{excelCatalogFor\}[\s\S]*?onSaved=\{handleWorkerIntakeSaved\}/);
  assert.match(live, /data-testid="open-excel-import-dialog"/);
  assert.match(live, /data-testid="workspace-mode-two-step"/);
  assert.match(live, /data-testid="workspace-mode-legacy"/);
});

test("Review #664 regressions: post-attach skips draft persistence/beforeunload, worker_id deep-link clears stale state, clearing Bank clears bank_name", () => {
  // P1 #2: attached outcome clears storage and skips both saveWorkerIntakeDraft and beforeunload
  assert.match(
    component,
    /if \(step2Outcome\.kind === "attached"\) \{\s*clearWorkerIntakeDraft\(\);\s*return;\s*\}/,
  );
  assert.match(
    component,
    /if \(step2Outcome\.kind === "attached" \|\| !hasUnsavedWorkerIntakeDraft\(draft\)\) return;/,
  );

  // P2a: worker_id deep-link skips stale draft for other worker and resets lookupState + step2IdempotencyKey
  assert.match(
    component,
    /!initialWorkerId \|\| saved\.selectedProfile\?\.worker_id === initialWorkerId/,
  );
  assert.match(
    component,
    /const sameWorker = current\.selectedProfile\?\.worker_id === summary\.worker_id;/,
  );
  assert.match(
    component,
    /step2IdempotencyKey: sameWorker \? current\.step2IdempotencyKey : null/,
  );

  // P2b: clearing Bank select clears bank_name to empty string
  assert.match(
    component,
    /bank_name: bankId === "" \? "" : \(bank\?\.display_name \?\? ""\)/,
  );
});

function findCurrentTargetInFunctionalStateUpdaters(source) {
  const hits = [];
  const pattern = /\b(set[A-Z][A-Za-z0-9_]*)\s*\(\s*(?:\([^)]*\)\s*=>|[A-Za-z_$][A-Za-z0-9_$]*\s*=>|function\b)/g;
  for (const match of source.matchAll(pattern)) {
    const startIdx = match.index;
    const openParenIdx = source.indexOf("(", startIdx);
    let depth = 0;
    let endIdx = -1;
    let inQuote = null;
    let inLineComment = false;
    let inBlockComment = false;
    for (let i = openParenIdx; i < source.length; i += 1) {
      const ch = source[i];
      const next = source[i + 1];
      if (inLineComment) {
        if (ch === "\n") inLineComment = false;
        continue;
      }
      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          i += 1;
        }
        continue;
      }
      if (inQuote) {
        if (ch === "\\") {
          i += 1;
          continue;
        }
        if (ch === inQuote) inQuote = null;
        continue;
      }
      if (ch === "/" && next === "/") {
        inLineComment = true;
        i += 1;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i += 1;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        inQuote = ch;
        continue;
      }
      if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }
    if (endIdx === -1) continue;
    const callText = source.slice(startIdx, endIdx + 1);
    if (/\bcurrentTarget\b/.test(callText)) {
      const line = source.slice(0, startIdx).split("\n").length;
      hits.push({ setter: match[1], line });
    }
  }
  return hits;
}

test("React 19 AT-02 regression: never read event.currentTarget inside setInlineEditForm or any functional state updater", () => {
  // Self-check that the detector catches the exact React 19 post-dispatch crash pattern
  const brokenSample = `onChange={(event) => setInlineEditForm((curr) => ({ ...curr, display_name: event.currentTarget.value }))}`;
  assert.equal(findCurrentTargetInFunctionalStateUpdaters(brokenSample).length, 1);

  // Verify all 4 AT-02 inline edit handlers capture event.currentTarget.value synchronously
  // before invoking setInlineEditForm((curr) => ...).
  assert.match(
    component,
    /const value = event\.currentTarget\.value;\s*setInlineEditForm\(\(curr\) => \(\{\s*\.\.\.curr,\s*display_name: value,\s*\}\)\);/,
  );
  assert.match(
    component,
    /const value = event\.currentTarget\.value;\s*setInlineEditForm\(\(curr\) => \(\{\s*\.\.\.curr,\s*phone: value,\s*\}\)\);/,
  );
  assert.match(
    component,
    /const value = event\.currentTarget\.value;\s*setInlineEditForm\(\(curr\) => \(\{\s*\.\.\.curr,\s*gender: normalizeGenderOption\(value\),\s*\}\)\);/,
  );
  assert.match(
    component,
    /const value = event\.currentTarget\.value;\s*setInlineEditForm\(\(curr\) => \(\{\s*\.\.\.curr,\s*address: value,\s*\}\)\);/,
  );

  const phase5Files = [
    "./worker-intake-two-step.tsx",
    "./worker-profile-excel-import-dialog.tsx",
    "./worker-operations.tsx",
    "./worker-detail-dialog.tsx",
    "./worker-review-holds-panel.tsx",
    "../app-shell/transfer-notifications-control.tsx",
    "../admin/worker-edit-history-manager.tsx",
    "./direct-entry-live.tsx",
  ];
  for (const relPath of phase5Files) {
    const src = readFileSync(new URL(relPath, import.meta.url), "utf8");
    const hits = findCurrentTargetInFunctionalStateUpdaters(src);
    assert.deepEqual(
      hits,
      [],
      `${relPath} must capture event.currentTarget synchronously before calling a functional state updater: ${JSON.stringify(hits)}`,
    );
  }
});

test("Temporary Loan Step 2 UI exposes 2-option assignment selector, KPI yes/no toggle, HRP-only guard, and home project selector", () => {
  assert.match(component, /data-testid="intake-step2-assignment-kind-group"/);
  assert.match(component, /data-testid="intake-step2-assignment-standard"/);
  assert.match(component, /data-testid="intake-step2-assignment-loan"/);
  assert.match(component, /data-testid="intake-step2-loan-kpi-group"/);
  assert.match(component, /data-testid="intake-step2-loan-kpi-yes"/);
  assert.match(component, /data-testid="intake-step2-loan-kpi-no"/);
  assert.match(component, /Tính \+1 công tuyển dụng/);
  assert.match(component, /Không tính công tuyển dụng \(0 công\)/);
  assert.match(component, /loan_counts_for_recruitment_kpi/);
  assert.match(component, /data-testid="intake-step2-loan-home-select"/);
  assert.match(component, /Điều động tăng cường \/ Lương ngày \(giữ biên chế dự án cũ\)/);
  assert.match(component, /loan_home_candidates/);
});

test("Wave 2 (Item 3): /direct-entry Step 2 prefills worker_id + project_id and shows dismissible CRM handoff reminder banner above Step 1", async () => {
  // 1. Structural assertions & React 19 currentTarget safety for new components
  assert.match(component, /data-testid="intake-crm-handoff-banner"/);
  assert.match(component, /data-testid="intake-crm-handoff-link"/);
  assert.match(component, /href="\/direct-entry\/workers\?tab=crm-handoff"/);
  assert.match(component, /Mở danh sách chờ tiếp nhận/);
  assert.match(component, /data-testid="intake-crm-handoff-dismiss"/);
  assert.match(component, /project_id:\s*initialProjectId \|\| current\.step2Form\.project_id/);
  assert.match(component, /CRM_NOTIFICATIONS_CHANGED_EVENT/);

  for (const relPath of [
    "./root-worker-profile-detail-dialog.tsx",
    "./crm-pending-handoffs-panel.tsx",
  ]) {
    const src = readFileSync(new URL(relPath, import.meta.url), "utf8");
    assert.deepEqual(findCurrentTargetInFunctionalStateUpdaters(src), []);
  }

  // 2. Behavioral mount of WorkerIntakeTwoStep for BOTH banner (Step 1) and worker_id + project_id prefill (Step 2)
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
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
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
  };
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key: key ?? null });
  const makeStub = (name) => {
    const fn = ({ children }) => jsx("div", { children });
    fn.__isStub = true;
    Object.defineProperty(fn, "name", { value: name });
    return fn;
  };
  const LinkStub = ({ href, children, ...rest }) => jsx("a", { href, ...rest, children });
  const collectNodes = (node, out = []) => {
    if (node == null || typeof node !== "object") return out;
    if (Array.isArray(node)) {
      for (const item of node) collectNodes(item, out);
      return out;
    }
    if ("type" in node) {
      out.push(node);
      for (const value of Object.values(node.props ?? {})) {
        if (value && typeof value === "object") collectNodes(value, out);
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

  const WORKER_ID = "11111111-2222-4333-8444-555555555555";
  const PROJECT_B = "PRJ_BETA";
  const REC_HRP_ID = "98610000-0000-4000-8000-000000000001";
  const REC_VENDOR_ID = "98610000-0000-4000-8000-000000000002";
  const fakeCatalog = {
    effective_date: "2026-12-11",
    projects: [
      { project_id: "PRJ_ALPHA", display_name: "Dự án Alpha" },
      { project_id: PROJECT_B, display_name: "Dự án Beta" },
    ],
    recruiters: [
      {
        recruiter_id: REC_HRP_ID,
        display_name: "Trần Vĩnh HRP",
        personnel_code: "vinht.td",
        provider_type: "hrp",
        vendor_id: null,
        team_id: "98600000-0000-4000-8000-000000000011",
        team_display_name: "Đội Tuyển Bắc",
        label: "Trần Vĩnh HRP · vinht.td · Đội Tuyển Bắc",
      },
      {
        recruiter_id: REC_VENDOR_ID,
        display_name: "Công ty Đối Tác Beta",
        personnel_code: null,
        provider_type: "vendor",
        vendor_id: "V_BETA",
        team_id: null,
        team_display_name: null,
        label: "Công ty Đối Tác Beta",
      },
    ],
    labor_types: [
      { labor_type_key: "TEMPORARY", display_name: "Thời vụ", active: true, sort_order: 1 },
    ],
    collaborators: [
      { collaborator_id: "CTV_01", display_name: "Nguyễn Thị CTV", active: true },
    ],
  };

  const req = Module.createRequire(path.join(repoRoot, "package.json"));
  const intakePath = path.join(repoRoot, "src/components/direct-entry/worker-intake-two-step.tsx");
  const mounts = [];
  const resolveSubComponents = (node, inst, pathPrefix = "root") => {
    if (node == null || typeof node !== "object") return node;
    if (Array.isArray(node)) {
      return node.map((item, idx) => resolveSubComponents(item, inst, `${pathPrefix}.${idx}`));
    }
    if ("type" in node && typeof node.type === "function" && !node.type.__isStub && node.type.name === "CatalogFilterCombobox") {
      const subKey = `${pathPrefix}:${node.props?.id ?? "combo"}`;
      if (!inst.subInstances.has(subKey)) {
        inst.subInstances.set(subKey, { slots: [], cursor: 0 });
      }
      const sub = inst.subInstances.get(subKey);
      const prevInst = activeInst;
      sub.cursor = 0;
      activeInst = {
        slots: sub.slots,
        get cursor() { return sub.cursor; },
        set cursor(v) { sub.cursor = v; },
        get dirty() { return inst.dirty; },
        set dirty(v) { inst.dirty = v; },
        get unmounted() { return inst.unmounted; },
        pendingEffects: inst.pendingEffects,
        cleanups: inst.cleanups,
      };
      const out = node.type(node.props);
      activeInst = prevInst;
      return resolveSubComponents(out, inst, subKey);
    }
    if ("type" in node && node.props) {
      const nextProps = { ...node.props };
      if (nextProps.children !== undefined) {
        nextProps.children = resolveSubComponents(nextProps.children, inst, pathPrefix);
      }
      return { ...node, props: nextProps };
    }
    return node;
  };
  const mountComponent = async (Component, props) => {
    const inst = {
      slots: [],
      subInstances: new Map(),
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
      const rawTree = Component(props);
      activeInst = null;
      inst.tree = resolveSubComponents(rawTree, inst);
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

  let handoffsCountResponse = 3;
  let handoffsStatus = 200;

  try {
    globalThis.window = {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return true;
      },
      sessionStorage: {
        getItem() {
          return null;
        },
        setItem() {},
        removeItem() {},
      },
    };
    globalThis.fetch = async (url) => {
      const urlStr = String(url);
      if (urlStr === "/api/crm/handoffs") {
        if (handoffsStatus !== 200) {
          return Response.json({ ok: false, code: "CRM_FORBIDDEN" }, { status: handoffsStatus });
        }
        return Response.json(
          { ok: true, data: { total_count: handoffsCountResponse, items: [] } },
          { status: 200 },
        );
      }
      if (urlStr === `/api/direct-entry/worker-profiles/${WORKER_ID}`) {
        return Response.json(
          {
            ok: true,
            profile: {
              worker_id: WORKER_ID,
              worker_code: "NLD-0002947",
              identity_status: "VERIFIED",
              display_name: "Nguyễn Thị Handoff",
              date_of_birth: "1996-05-12",
              gender: "FEMALE",
              phone: "0912345678",
              address: "Hà Nội",
              national_id_kind: "CCCD_12",
              national_id: "001234567890",
              national_id_masked: "001******890",
              cccd_ref: "ref-1",
              national_id_issued_at: "2022-01-01",
              national_id_issued_place: "Cục CS QLHC",
              version: 2,
              cccd_locked: false,
              created_at: "2026-12-01T00:00:00.000Z",
              updated_at: "2026-12-01T00:00:00.000Z",
              allowed_actions: {
                can_intake_edit: true,
                can_privileged_edit: false,
                can_privileged_edit_cccd: false,
                can_attach_project: true,
              },
              episode_count: 0,
              requested_worker_id: WORKER_ID,
              merged_from_worker_id: null,
              episodes: [],
              revisions: null,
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
      if (request === "jsqr") return { __esModule: true, default: () => null };
      if (request === "lucide-react") {
        return new Proxy({}, { get: (_, p) => (p === "__esModule" ? true : makeStub(String(p))) });
      }
      if (request.endsWith(".css")) {
        const cssProxy = new Proxy({}, { get: (_, p) => String(p) });
        return { __esModule: true, default: cssProxy };
      }
      if (request === "@/components/ui/notify-provider") {
        const noop = () => {};
        return { __esModule: true, useNotify: () => ({ success: noop, error: noop, warning: noop, info: noop }) };
      }
      if (request === "@/lib/appearance/branding-context") {
        return {
          __esModule: true,
          useOrgBranding: () => ({
            brandName: "HRPartner",
            shortName: "HRP",
            companyLegalName: "HRPartner",
            supportHotline: "0366 060 116",
          }),
        };
      }
      if (request === "@/components/direct-entry/crm-pending-handoffs-panel") {
        return {
          __esModule: true,
          CRM_HANDOFFS_ENDPOINT: "/api/crm/handoffs",
          CRM_NOTIFICATIONS_CHANGED_EVENT: "bi:crm-notifications-changed",
          parseCrmPendingHandoffsResponse: (payload) =>
            payload?.ok === true && payload?.data
              ? { total_count: payload.data.total_count ?? 0, items: payload.data.items ?? [] }
              : { total_count: 0, items: [] },
        };
      }
      if (request === "@/components/ui/catalog-filter-combobox") {
        return origLoad.call(
          this,
          path.join(repoRoot, "src/components/ui/catalog-filter-combobox.tsx"),
          parent,
          isMain,
        );
      }
      if (request.startsWith("@/components/")) {
        return new Proxy({}, { get: (_, p) => (p === "__esModule" ? true : makeStub(String(p))) });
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

    delete req.cache[intakePath];
    const { WorkerIntakeTwoStep } = req(intakePath);

    // 2a. Step 1 renders compact dismissible CRM reminder banner when total_count > 0
    const step1Mount = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-11",
      catalog: fakeCatalog,
      capabilities: ["entry_create"],
    });
    const banner = collectNodes(step1Mount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "intake-crm-handoff-banner",
    );
    assert.ok(banner);
    assert.ok(textOf(banner).includes("Có 3 ứng viên từ CRM đang chờ bạn tiếp nhận vào dự án."));
    const bannerLink = collectNodes(banner).find(
      (n) => n.props?.["data-testid"] === "intake-crm-handoff-link",
    );
    assert.ok(bannerLink);
    assert.equal(bannerLink.props.href, "/direct-entry/workers?tab=crm-handoff");
    assert.equal(textOf(bannerLink), "Mở danh sách chờ tiếp nhận");

    // Dismissing hides the banner cleanly
    collectNodes(banner)
      .find((n) => n.props?.["data-testid"] === "intake-crm-handoff-dismiss")
      .props.onClick();
    await step1Mount.flush();
    assert.equal(
      collectNodes(step1Mount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "intake-crm-handoff-banner",
      ),
      undefined,
    );

    // 2b. Fail-open on 403 -> banner stays hidden
    handoffsStatus = 403;
    const deniedBannerMount = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-11",
      catalog: fakeCatalog,
      capabilities: ["entry_create"],
    });
    assert.equal(
      collectNodes(deniedBannerMount.inst.tree).find(
        (n) => n.props?.["data-testid"] === "intake-crm-handoff-banner",
      ),
      undefined,
    );

    // 2c. /direct-entry?worker_id=<id>&project_id=<target_project_id> auto-loads worker_id into Step 2 AND pre-selects project_id
    handoffsStatus = 200;
    handoffsCountResponse = 1;
    const step2PrefillMount = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-11",
      catalog: fakeCatalog,
      capabilities: ["entry_create"],
      initialWorkerId: WORKER_ID,
      initialProjectId: PROJECT_B,
    });
    const step2Card = collectNodes(step2PrefillMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "intake-step-2",
    );
    assert.ok(step2Card);
    assert.ok(textOf(step2Card).includes("NLD-0002947"));
    assert.ok(textOf(step2Card).includes("Nguyễn Thị Handoff"));
    const projectSelect = collectNodes(step2Card).find(
      (n) => n.props?.["data-testid"] === "intake-step2-project",
    );
    assert.ok(projectSelect);
    assert.equal(projectSelect.props["data-selected-value"], PROJECT_B);
    assert.equal(projectSelect.props.value, "Dự án Beta");

    // 2c-bis. Item 7 comboboxes: keywords search, NO UUID match on recruiter, clear, CTV gating
    const getStep2Nodes = () => collectNodes(step2PrefillMount.inst.tree);
    const prjCombo = () => getStep2Nodes().find((n) => n.props?.["data-testid"] === "intake-step2-project");
    prjCombo().props.onFocus();
    await step2PrefillMount.flush();
    prjCombo().props.onChange({ target: { value: "PRJ_ALPHA" } });
    await step2PrefillMount.flush();
    const prjAlphaOpt = getStep2Nodes().find((n) => n.props?.["data-option-value"] === "PRJ_ALPHA");
    assert.ok(prjAlphaOpt, "Project combobox must match by project code keyword");
    prjAlphaOpt.props.onClick();
    await step2PrefillMount.flush();
    assert.equal(prjCombo().props["data-selected-value"], "PRJ_ALPHA");

    // Switch provider -> hrp & verify recruiter search matches login/name but NEVER hex UUID
    const providerSel = () => getStep2Nodes().find((n) => n.props?.["data-testid"] === "intake-step2-provider");
    providerSel().props.onChange({ currentTarget: { value: "hrp" } });
    await step2PrefillMount.flush();
    const recCombo = () => getStep2Nodes().find((n) => n.props?.["data-testid"] === "intake-step2-recruiter");
    assert.equal(recCombo().props.placeholder, "Gõ tên, mã hoặc login nhân viên HRP...");
    recCombo().props.onFocus();
    await step2PrefillMount.flush();
    recCombo().props.onChange({ target: { value: "98610000" } });
    await step2PrefillMount.flush();
    assert.equal(
      getStep2Nodes().filter((n) => n.props?.role === "option").length,
      0,
      "Hex UUID substring must NOT match recruiter combobox options",
    );
    recCombo().props.onChange({ target: { value: "vinht.td" } });
    await step2PrefillMount.flush();
    const hrpOpt = getStep2Nodes().find((n) => n.props?.["data-option-value"] === REC_HRP_ID);
    assert.ok(hrpOpt, "HRP recruiter must match by personnel_code");
    hrpOpt.props.onClick();
    await step2PrefillMount.flush();
    assert.equal(recCombo().props["data-selected-value"], REC_HRP_ID);

    // Switch provider -> vendor & verify vendor_id keyword matches without UUID match
    providerSel().props.onChange({ currentTarget: { value: "vendor" } });
    await step2PrefillMount.flush();
    assert.equal(recCombo().props["data-selected-value"], "");
    assert.equal(recCombo().props.placeholder, "Gõ tìm tên hoặc mã Vendor...");
    recCombo().props.onFocus();
    await step2PrefillMount.flush();
    recCombo().props.onChange({ target: { value: "V_BETA" } });
    await step2PrefillMount.flush();
    assert.ok(
      getStep2Nodes().find((n) => n.props?.["data-option-value"] === REC_VENDOR_ID),
      "Vendor combobox must match by vendor_id keyword",
    );

    // Switch provider -> ctv & verify CTV combobox unlocks after HRP recruiter selection
    providerSel().props.onChange({ currentTarget: { value: "ctv" } });
    await step2PrefillMount.flush();
    const ctvCombo = () => getStep2Nodes().find((n) => n.props?.["data-testid"] === "intake-step2-collaborator");
    assert.equal(ctvCombo().props.disabled, true);
    recCombo().props.onFocus();
    await step2PrefillMount.flush();
    getStep2Nodes().find((n) => n.props?.["data-option-value"] === REC_HRP_ID).props.onClick();
    await step2PrefillMount.flush();
    assert.equal(ctvCombo().props.disabled, false);
    ctvCombo().props.onFocus();
    await step2PrefillMount.flush();
    ctvCombo().props.onChange({ target: { value: "CTV_01" } });
    await step2PrefillMount.flush();
    getStep2Nodes().find((n) => n.props?.["data-option-value"] === "CTV_01").props.onClick();
    await step2PrefillMount.flush();
    assert.equal(ctvCombo().props["data-selected-value"], "CTV_01");

    // 2d. Masked phone in Step 1 lookup + inline edit omits phone when blank, rejects '*', and submits real phone
    const maskedWorker = {
      worker_id: WORKER_ID,
      worker_code: "NLD-0003843",
      identity_status: "VERIFIED",
      display_name: "Dương Trung Thành",
      date_of_birth: null,
      gender: "MALE",
      phone: "03****2856",
      phone_masked: true,
      address: "Bắc Ninh",
      national_id_kind: "CCCD_12",
      national_id: "026208007755",
      national_id_masked: "026******755",
      cccd_ref: "CCCD_REF_1",
      national_id_issued_at: null,
      national_id_issued_place: null,
      version: 1,
      cccd_locked: true,
      created_at: "2026-12-01T00:00:00.000Z",
      updated_at: "2026-12-01T00:00:00.000Z",
      allowed_actions: {
        can_intake_edit: true,
        can_privileged_edit: false,
        can_privileged_edit_cccd: false,
        can_attach_project: true,
      },
      episode_count: 1,
      active_episodes: [],
      loan_home_candidates: [],
    };
    const patchCalls = [];
    const prevFetchForMask = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u === "/api/direct-entry/worker-profiles/lookup" && init?.method === "POST") {
        return Response.json(
          {
            ok: true,
            status: "EXISTING_PROFILE",
            cccd_ref: "CCCD_REF_1",
            national_id: "026208007755",
            national_id_masked: "026******755",
            profile: maskedWorker,
            reconciliation: null,
          },
          { status: 200 },
        );
      }
      if (u === `/api/direct-entry/worker-profiles/${WORKER_ID}` && init?.method === "PATCH") {
        const payload = JSON.parse(String(init.body));
        patchCalls.push(payload);
        const nextPhone =
          Object.hasOwn(payload.patch, "phone") ? payload.patch.phone : maskedWorker.phone;
        return Response.json(
          {
            ok: true,
            worker_id: WORKER_ID,
            version: 2,
            changed_fields: Object.keys(payload.patch),
            replayed: false,
            profile: {
              ...maskedWorker,
              display_name: payload.patch.display_name ?? maskedWorker.display_name,
              phone: nextPhone ?? "03****2856",
              phone_masked: true,
              version: 2,
            },
          },
          { status: 200 },
        );
      }
      return prevFetchForMask(url, init);
    };

    const maskMount = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-11",
      catalog: fakeCatalog,
      capabilities: ["entry_create"],
    });
    const lookupInput = collectNodes(maskMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "intake-cccd-input",
    );
    assert.ok(lookupInput);
    lookupInput.props.onChange({ currentTarget: { value: "026208007755" } });
    await maskMount.flush();

    const phoneHint = collectNodes(maskMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "intake-existing-phone-masked-hint",
    );
    assert.ok(phoneHint);
    const editBtn = collectNodes(maskMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "intake-inline-edit-btn",
    );
    assert.ok(editBtn);
    editBtn.props.onClick();
    await maskMount.flush();

    const inlineForm = collectNodes(maskMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "intake-inline-edit-form",
    );
    assert.ok(inlineForm);
    const phoneInput = collectNodes(inlineForm).find(
      (n) => n.type === "input" && n.props?.type === "tel",
    );
    assert.ok(phoneInput);
    assert.equal(phoneInput.props.value, "", "Masked phone must not be prefilled into inline edit input");

    // Submitting without typing phone omits `phone` from PATCH
    await inlineForm.props.onSubmit({ preventDefault() {} });
    await maskMount.flush();
    assert.equal(patchCalls.length, 1);
    assert.equal(Object.hasOwn(patchCalls[0].patch, "phone"), false);

    // Re-open, type '*' -> client blocks with WORKER_PHONE_INVALID, then type real phone -> sends PATCH
    const editBtn2 = collectNodes(maskMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "intake-inline-edit-btn",
    );
    editBtn2.props.onClick();
    await maskMount.flush();
    const form2 = collectNodes(maskMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "intake-inline-edit-form",
    );
    const phoneInput2 = collectNodes(form2).find((n) => n.type === "input" && n.props?.type === "tel");
    phoneInput2.props.onChange({ currentTarget: { value: "03****2856" } });
    await maskMount.flush();
    const form2AfterInput = collectNodes(maskMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "intake-inline-edit-form",
    );
    await form2AfterInput.props.onSubmit({ preventDefault() {} });
    await maskMount.flush();
    assert.equal(patchCalls.length, 1, "Phone containing '*' must be blocked client-side");

    const form3 = collectNodes(maskMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "intake-inline-edit-form",
    );
    const tel3 = collectNodes(form3).find((n) => n.type === "input" && n.props?.type === "tel");
    tel3.props.onChange({ currentTarget: { value: "0988777666" } });
    await maskMount.flush();
    const form3AfterInput = collectNodes(maskMount.inst.tree).find(
      (n) => n.props?.["data-testid"] === "intake-inline-edit-form",
    );
    await form3AfterInput.props.onSubmit({ preventDefault() {} });
    await maskMount.flush();
    assert.equal(patchCalls.length, 2);
    assert.equal(patchCalls[1].patch.phone, "0988777666");

    // 2e. Item 6.2: TEMPORARY_LOAN KPI yes/no toggle, 3 success states, and masked out-of-scope prefill
    const OUT_OF_SCOPE_WORKER_ID = "22222222-3333-4444-8555-666666666666";
    const HOME_ENTRY_ID = "33333333-4444-4555-8666-777777777777";
    const attachRequests = [];
    let attachResponseFactory = (payload) => ({
      ok: true,
      outcome: "CREATED",
      created: true,
      replayed: false,
      worker_id: OUT_OF_SCOPE_WORKER_ID,
      worker_code: "NLD-0004123",
      entry_id: "44444444-5555-4666-8777-888888888888",
      employee_code: "hrp-0004123",
      submission_id: "55555555-6666-4777-8888-999999999999",
      submission_state: "SUBMITTED",
      project_id: payload.project_id,
      first_work_date: payload.first_work_date,
      visible: true,
      intake_confirmation_status: "PENDING",
      assignment_kind: "TEMPORARY_LOAN",
      loan_home_entry_id: HOME_ENTRY_ID,
      loan_counts_for_recruitment_kpi: payload.loan_counts_for_recruitment_kpi ?? true,
      counts_for_recruitment_kpi: false,
      conflicting_episode: {
        entry_id: HOME_ENTRY_ID,
        project_id: "PRJ_ALPHA",
        project_name: "Dự án Alpha",
      },
    });
    const prevFetchLoan = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u === `/api/direct-entry/worker-profiles/${OUT_OF_SCOPE_WORKER_ID}`) {
        return Response.json(
          {
            ok: true,
            profile: {
              worker_id: OUT_OF_SCOPE_WORKER_ID,
              worker_code: "NLD-0004123",
              identity_status: "VERIFIED",
              display_name: "Lê Ngoài Phạm Vi",
              date_of_birth: "1995-03-10",
              gender: "MALE",
              phone: "09****3456",
              phone_masked: true,
              address: null,
              national_id_kind: "CCCD_12",
              national_id: null,
              national_id_masked: "001******890",
              cccd_ref: "ref-oos",
              national_id_issued_at: null,
              national_id_issued_place: null,
              version: 1,
              cccd_locked: true,
              created_at: "2026-12-01T00:00:00.000Z",
              updated_at: "2026-12-01T00:00:00.000Z",
              allowed_actions: {
                can_intake_edit: true,
                can_privileged_edit: false,
                can_privileged_edit_cccd: false,
                can_attach_project: true,
              },
              episode_count: 1,
              active_episodes: [],
              loan_home_candidates: [
                {
                  entry_id: HOME_ENTRY_ID,
                  project_id: "PRJ_ALPHA",
                  project_name: "Dự án Alpha",
                  first_work_date: "2026-12-01",
                },
              ],
              requested_worker_id: OUT_OF_SCOPE_WORKER_ID,
              merged_from_worker_id: null,
              episodes: [],
              revisions: null,
            },
          },
          { status: 200 },
        );
      }
      if (
        u === `/api/direct-entry/worker-profiles/${OUT_OF_SCOPE_WORKER_ID}/projects` &&
        init?.method === "POST"
      ) {
        const body = JSON.parse(String(init.body));
        attachRequests.push(body);
        return Response.json(attachResponseFactory(body), { status: 200 });
      }
      return prevFetchLoan(url, init);
    };

    const loanMount = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-11",
      catalog: fakeCatalog,
      capabilities: ["entry_create"],
      initialWorkerId: OUT_OF_SCOPE_WORKER_ID,
      initialProjectId: PROJECT_B,
    });
    const getLoanNodes = () => collectNodes(loanMount.inst.tree);
    const loanStep2 = getLoanNodes().find((n) => n.props?.["data-testid"] === "intake-step-2");
    assert.ok(loanStep2);
    // Out-of-scope masked CCCD and masked phone render cleanly without throwing
    assert.ok(textOf(loanStep2).includes("001******890"));
    assert.ok(textOf(loanStep2).includes("09****3456"));

    // Select HRP provider + recruiter + TEMPORARY_LOAN
    getLoanNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-provider")
      .props.onChange({ currentTarget: { value: "hrp" } });
    await loanMount.flush();
    getLoanNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-recruiter")
      .props.onFocus();
    await loanMount.flush();
    getLoanNodes()
      .find((n) => n.props?.["data-option-value"] === REC_HRP_ID)
      .props.onClick();
    await loanMount.flush();
    getLoanNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-assignment-loan")
      .props.onChange();
    await loanMount.flush();

    const kpiYes = getLoanNodes().find((n) => n.props?.["data-testid"] === "intake-step2-loan-kpi-yes");
    const kpiNo = getLoanNodes().find((n) => n.props?.["data-testid"] === "intake-step2-loan-kpi-no");
    assert.ok(kpiYes && kpiNo, "Loan KPI yes/no radios must render inside Hình thức điều động");
    assert.equal(kpiYes.props.checked, true);
    assert.equal(kpiNo.props.checked, false);

    // State 1: Submit with default (+1 công)
    await getLoanNodes()
      .find((n) => n.type === "form")
      .props.onSubmit({ preventDefault() {} });
    await loanMount.flush();
    assert.equal(attachRequests[0].loan_counts_for_recruitment_kpi, true);
    assert.ok(
      textOf(getLoanNodes().find((n) => n.props?.["data-testid"] === "intake-step2-success")).includes(
        "Có tính công tuyển (+1 sau khi xác nhận)",
      ),
    );

    // State 2: Mount again, choose 0 công -> sends false -> shows "Không tính công tuyển (0 công)"
    const loanZeroMount = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-11",
      catalog: fakeCatalog,
      capabilities: ["entry_create"],
      initialWorkerId: OUT_OF_SCOPE_WORKER_ID,
      initialProjectId: PROJECT_B,
    });
    const getZeroNodes = () => collectNodes(loanZeroMount.inst.tree);
    getZeroNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-provider")
      .props.onChange({ currentTarget: { value: "hrp" } });
    await loanZeroMount.flush();
    getZeroNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-recruiter")
      .props.onFocus();
    await loanZeroMount.flush();
    getZeroNodes()
      .find((n) => n.props?.["data-option-value"] === REC_HRP_ID)
      .props.onClick();
    await loanZeroMount.flush();
    getZeroNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-assignment-loan")
      .props.onChange();
    await loanZeroMount.flush();
    getZeroNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-loan-kpi-no")
      .props.onChange();
    await loanZeroMount.flush();
    await getZeroNodes()
      .find((n) => n.type === "form")
      .props.onSubmit({ preventDefault() {} });
    await loanZeroMount.flush();
    assert.equal(attachRequests[1].loan_counts_for_recruitment_kpi, false);
    assert.ok(
      textOf(getZeroNodes().find((n) => n.props?.["data-testid"] === "intake-step2-success")).includes(
        "Không tính công tuyển (0 công)",
      ),
    );

    // State 3: CONFIRMED with 30-day duplicate KPI suppression
    attachResponseFactory = (payload) => ({
      ok: true,
      outcome: "CREATED",
      created: true,
      replayed: false,
      worker_id: OUT_OF_SCOPE_WORKER_ID,
      worker_code: "NLD-0004123",
      entry_id: "44444444-5555-4666-8777-888888888889",
      employee_code: "hrp-0004124",
      submission_id: "55555555-6666-4777-8888-999999999990",
      submission_state: "SUBMITTED",
      project_id: payload.project_id,
      first_work_date: payload.first_work_date,
      visible: true,
      intake_confirmation_status: "CONFIRMED",
      assignment_kind: "TEMPORARY_LOAN",
      loan_home_entry_id: HOME_ENTRY_ID,
      loan_counts_for_recruitment_kpi: true,
      counts_for_recruitment_kpi: false,
    });
    const loanDupMount = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-11",
      catalog: fakeCatalog,
      capabilities: ["entry_create"],
      initialWorkerId: OUT_OF_SCOPE_WORKER_ID,
      initialProjectId: PROJECT_B,
    });
    const getDupNodes = () => collectNodes(loanDupMount.inst.tree);
    getDupNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-provider")
      .props.onChange({ currentTarget: { value: "hrp" } });
    await loanDupMount.flush();
    getDupNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-recruiter")
      .props.onFocus();
    await loanDupMount.flush();
    getDupNodes()
      .find((n) => n.props?.["data-option-value"] === REC_HRP_ID)
      .props.onClick();
    await loanDupMount.flush();
    getDupNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-assignment-loan")
      .props.onChange();
    await loanDupMount.flush();
    await getDupNodes()
      .find((n) => n.type === "form")
      .props.onSubmit({ preventDefault() {} });
    await loanDupMount.flush();
    assert.ok(
      textOf(getDupNodes().find((n) => n.props?.["data-testid"] === "intake-step2-success")).includes(
        "Không tính công tuyển lặp trong 30 ngày",
      ),
    );

    // 2f. 0-KPI TEMPORARY_LOAN locks original home recruiter, injects synthetic fallback options,
    //     unblocks loan radio from Vendor/CTV, syncs across 2 home projects & sessionStorage restore
    const { applyLockedHomeRecruiterToStep2Form } = req(intakePath);
    const baseStep2Form = {
      project_id: PROJECT_B,
      first_work_date: "2026-12-11",
      provider_type: "",
      recruiter_id: "",
      collaborator_id: "",
      labor_type: "TEMPORARY",
      employment_status: "ON",
      assignment_kind: "TEMPORARY_LOAN",
      loan_home_entry_id: "",
      loan_counts_for_recruitment_kpi: false,
      general_note: "",
      bank_id: "",
      bank_name: "",
      account_number: "",
      account_holder_name: "",
    };
    const mappedVendor = applyLockedHomeRecruiterToStep2Form(baseStep2Form, {
      entry_id: HOME_ENTRY_ID,
      project_id: "PRJ_ALPHA",
      project_name: "Dự án Alpha",
      first_work_date: "2026-12-01",
      provider_type: "vendor",
      recruiter_id: "98610000-0000-4000-8000-000000000099",
      collaborator_id: null,
    });
    assert.equal(mappedVendor.provider_type, "vendor");
    assert.equal(mappedVendor.recruiter_id, "98610000-0000-4000-8000-000000000099");
    assert.equal(mappedVendor.collaborator_id, "");
    assert.equal(
      applyLockedHomeRecruiterToStep2Form(mappedVendor, {
        entry_id: HOME_ENTRY_ID,
        project_id: "PRJ_ALPHA",
        project_name: "Dự án Alpha",
        first_work_date: "2026-12-01",
        provider_type: "vendor",
        recruiter_id: "98610000-0000-4000-8000-000000000099",
        collaborator_id: null,
      }),
      mappedVendor,
      "applyLockedHomeRecruiterToStep2Form must be idempotent",
    );
    const mappedCtv = applyLockedHomeRecruiterToStep2Form(baseStep2Form, {
      entry_id: HOME_ENTRY_ID,
      project_id: "PRJ_ALPHA",
      project_name: "Dự án Alpha",
      first_work_date: "2026-12-01",
      provider_type: "hrp",
      recruiter_id: REC_HRP_ID,
      collaborator_id: "CTV_OUT",
    });
    assert.equal(mappedCtv.provider_type, "ctv");
    assert.equal(mappedCtv.recruiter_id, REC_HRP_ID);
    assert.equal(mappedCtv.collaborator_id, "CTV_OUT");
    const mappedHrp = applyLockedHomeRecruiterToStep2Form(baseStep2Form, {
      entry_id: HOME_ENTRY_ID,
      project_id: "PRJ_ALPHA",
      project_name: "Dự án Alpha",
      first_work_date: "2026-12-01",
      provider_type: "hrp",
      recruiter_id: REC_HRP_ID,
      collaborator_id: null,
    });
    assert.equal(mappedHrp.provider_type, "hrp");
    assert.equal(mappedHrp.recruiter_id, REC_HRP_ID);
    assert.equal(mappedHrp.collaborator_id, "");

    const ZERO_LOCK_WORKER_ID = "66666666-7777-4888-8999-000000000001";
    const HOME_1_ID = "77777777-1111-4111-8111-000000000001";
    const HOME_2_ID = "77777777-2222-4222-8222-000000000002";
    const REC_INACTIVE_HRP = "98610000-0000-4000-8000-000000000077";
    const REC_VENDOR_OUT = "98610000-0000-4000-8000-000000000088";
    const catalogWithGamma = {
      ...fakeCatalog,
      projects: [
        ...fakeCatalog.projects,
        { project_id: "PRJ_GAMMA", display_name: "Dự án Gamma" },
      ],
    };

    const storageMap = new Map();
    globalThis.window.sessionStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => { storageMap.set(k, String(v)); },
      removeItem: (k) => { storageMap.delete(k); },
    };

    let zeroLockCandidates = [
      {
        entry_id: HOME_1_ID,
        project_id: "PRJ_ALPHA",
        project_name: "Dự án Alpha",
        first_work_date: "2026-12-01",
        recruiter_id: REC_INACTIVE_HRP,
        recruiter_display_name: "Nguyễn Đã Nghỉ",
        provider_type: "hrp",
        team_id: null,
        collaborator_id: null,
        collaborator_display_name: null,
        vendor_id: null,
        vendor_display_name: null,
      },
    ];
    const zeroLockAttachPayloads = [];
    const prevFetchZeroLock = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u === `/api/direct-entry/worker-profiles/${ZERO_LOCK_WORKER_ID}`) {
        return Response.json({
          ok: true,
          profile: {
            worker_id: ZERO_LOCK_WORKER_ID,
            worker_code: "NLD-0004999",
            identity_status: "VERIFIED",
            display_name: "Trần Tăng Cường",
            date_of_birth: "1994-05-01",
            gender: "MALE",
            phone: "09****9999",
            phone_masked: true,
            address: null,
            national_id_kind: "CCCD_12",
            national_id: null,
            national_id_masked: "001******999",
            cccd_ref: "ref-zero-lock",
            national_id_issued_at: null,
            national_id_issued_place: null,
            version: 1,
            cccd_locked: true,
            created_at: "2026-12-01T00:00:00.000Z",
            updated_at: "2026-12-01T00:00:00.000Z",
            allowed_actions: {
              can_intake_edit: false,
              can_privileged_edit: false,
              can_privileged_edit_cccd: false,
              can_attach_project: true,
            },
            episode_count: zeroLockCandidates.length,
            active_episodes: [],
            loan_home_candidates: zeroLockCandidates,
            requested_worker_id: ZERO_LOCK_WORKER_ID,
            merged_from_worker_id: null,
            episodes: [],
            revisions: null,
          },
        }, { status: 200 });
      }
      if (
        u === `/api/direct-entry/worker-profiles/${ZERO_LOCK_WORKER_ID}/projects` &&
        init?.method === "POST"
      ) {
        const body = JSON.parse(String(init.body));
        zeroLockAttachPayloads.push(body);
        return Response.json({
          ok: true,
          outcome: "CREATED",
          created: true,
          replayed: false,
          worker_id: ZERO_LOCK_WORKER_ID,
          worker_code: "NLD-0004999",
          entry_id: "88888888-1111-4111-8111-000000000001",
          employee_code: "hrp-0004999",
          submission_id: "99999999-1111-4111-8111-000000000001",
          submission_state: "SUBMITTED",
          project_id: body.project_id,
          first_work_date: body.first_work_date,
          visible: true,
          intake_confirmation_status: "PENDING",
          assignment_kind: "TEMPORARY_LOAN",
          loan_home_entry_id: body.loan_home_entry_id,
          loan_counts_for_recruitment_kpi: body.loan_counts_for_recruitment_kpi ?? false,
          counts_for_recruitment_kpi: false,
        }, { status: 200 });
      }
      return prevFetchZeroLock(url, init);
    };

    // 2f-1: Unblock loan radio when provider was Vendor or CTV, toggle 0 công <-> +1 công, synthetic fallback
    storageMap.clear();
    const mount1 = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-11",
      catalog: catalogWithGamma,
      capabilities: ["entry_create"],
      initialWorkerId: ZERO_LOCK_WORKER_ID,
      initialProjectId: PROJECT_B,
    });
    const getNodes1 = () => collectNodes(mount1.inst.tree);

    // Choose Vendor + REC_VENDOR_ID first -> loan radio must remain enabled
    getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-provider").props.onChange({
      currentTarget: { value: "vendor" },
    });
    await mount1.flush();
    getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-recruiter").props.onFocus();
    await mount1.flush();
    getNodes1().find((n) => n.props?.["data-option-value"] === REC_VENDOR_ID).props.onClick();
    await mount1.flush();
    const loanRadioFromVendor = getNodes1().find(
      (n) => n.props?.["data-testid"] === "intake-step2-assignment-loan",
    );
    assert.equal(loanRadioFromVendor.props.disabled, false, "Loan radio must NOT be disabled by Vendor provider");
    loanRadioFromVendor.props.onChange();
    await mount1.flush();
    assert.equal(
      getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-provider").props.value,
      "hrp",
    );
    assert.equal(
      getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-recruiter").props["data-selected-value"],
      "",
      "Selecting loan from Vendor clears non-HRP recruiter_id",
    );

    // Select CTV + REC_HRP_ID + CTV_01 on STANDARD, then select loan -> resets to hrp & keeps REC_HRP_ID
    getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-assignment-standard").props.onChange();
    await mount1.flush();
    getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-provider").props.onChange({
      currentTarget: { value: "ctv" },
    });
    await mount1.flush();
    getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-recruiter").props.onFocus();
    await mount1.flush();
    getNodes1().find((n) => n.props?.["data-option-value"] === REC_HRP_ID).props.onClick();
    await mount1.flush();
    getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-collaborator").props.onFocus();
    await mount1.flush();
    getNodes1().find((n) => n.props?.["data-option-value"] === "CTV_01").props.onClick();
    await mount1.flush();
    getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-assignment-loan").props.onChange();
    await mount1.flush();
    assert.equal(
      getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-provider").props.value,
      "hrp",
    );
    assert.equal(
      getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-recruiter").props["data-selected-value"],
      REC_HRP_ID,
      "Selecting loan from CTV keeps active HRP recruiter_id",
    );

    // Switch to 0 công -> locks to inactive HRP home recruiter + renders synthetic fallback display + hint
    getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-loan-kpi-no").props.onChange();
    await mount1.flush();
    assert.equal(
      getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-provider").props.disabled,
      true,
    );
    const lockedRecInput = getNodes1().find(
      (n) => n.props?.["data-testid"] === "intake-step2-recruiter",
    );
    assert.equal(lockedRecInput.props.disabled, true);
    assert.equal(lockedRecInput.props["data-selected-value"], REC_INACTIVE_HRP);
    assert.equal(
      lockedRecInput.props.value,
      "Nguyễn Đã Nghỉ",
      "Inactive home recruiter display name must render via synthetic fallback option",
    );
    assert.equal(
      getNodes1().find((n) => n.props?.["aria-label"] === "Xóa người tuyển"),
      undefined,
      "allowClear must be false when locked",
    );
    assert.ok(
      getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-loan-locked-recruiter-hint"),
    );

    // Toggle back to +1 công -> unlocks and clears inactive HRP recruiter
    getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-loan-kpi-yes").props.onChange();
    await mount1.flush();
    assert.equal(
      getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-provider").props.disabled,
      false,
    );
    assert.equal(
      getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-recruiter").props["data-selected-value"],
      "",
      "Switching back to +1 công must clear inactive home recruiter",
    );
    assert.equal(
      getNodes1().find((n) => n.props?.["data-testid"] === "intake-step2-loan-locked-recruiter-hint"),
      undefined,
    );

    // 2f-2: 2 home projects (Vendor out-of-catalog vs CTV out-of-catalog), home select switch & project change
    storageMap.clear();
    zeroLockCandidates = [
      {
        entry_id: HOME_1_ID,
        project_id: "PRJ_ALPHA",
        project_name: "Dự án Alpha",
        first_work_date: "2026-12-01",
        recruiter_id: REC_VENDOR_OUT,
        recruiter_display_name: "Vendor Ngoài Danh Mục",
        provider_type: "vendor",
        team_id: null,
        collaborator_id: null,
        collaborator_display_name: null,
        vendor_id: "V_OUT",
        vendor_display_name: "Vendor Ngoài Danh Mục",
      },
      {
        entry_id: HOME_2_ID,
        project_id: "PRJ_GAMMA",
        project_name: "Dự án Gamma",
        first_work_date: "2026-12-02",
        recruiter_id: REC_HRP_ID,
        recruiter_display_name: "Trần Vĩnh HRP",
        provider_type: "hrp",
        team_id: null,
        collaborator_id: "CTV_OUT",
        collaborator_display_name: "CTV Ngoài Danh Mục",
        vendor_id: null,
        vendor_display_name: null,
      },
    ];
    const mount2 = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-11",
      catalog: catalogWithGamma,
      capabilities: ["entry_create"],
      initialWorkerId: ZERO_LOCK_WORKER_ID,
      initialProjectId: PROJECT_B,
    });
    const getNodes2 = () => collectNodes(mount2.inst.tree);
    getNodes2().find((n) => n.props?.["data-testid"] === "intake-step2-assignment-loan").props.onChange();
    await mount2.flush();
    getNodes2().find((n) => n.props?.["data-testid"] === "intake-step2-loan-kpi-no").props.onChange();
    await mount2.flush();

    // Submit with 0 công before picking one of 2 home projects -> asks for home project first
    await getNodes2().find((n) => n.type === "form").props.onSubmit({ preventDefault() {} });
    await mount2.flush();
    assert.ok(
      textOf(mount2.inst.tree).includes("Vui lòng chọn dự án chính đang giữ biên chế cho đợt tăng cường."),
    );
    assert.equal(zeroLockAttachPayloads.length, 0);

    // Pick Home 1 (Vendor) -> displays synthetic Vendor name & locks
    getNodes2()
      .find((n) => n.props?.["data-testid"] === "intake-step2-loan-home-select")
      .props.onChange({ currentTarget: { value: HOME_1_ID } });
    await mount2.flush();
    assert.equal(
      getNodes2().find((n) => n.props?.["data-testid"] === "intake-step2-provider").props.value,
      "vendor",
    );
    assert.equal(
      getNodes2().find((n) => n.props?.["data-testid"] === "intake-step2-recruiter").props.value,
      "Vendor Ngoài Danh Mục",
    );

    // Switch to Home 2 (CTV) -> displays synthetic CTV name & locks all 3 controls
    getNodes2()
      .find((n) => n.props?.["data-testid"] === "intake-step2-loan-home-select")
      .props.onChange({ currentTarget: { value: HOME_2_ID } });
    await mount2.flush();
    assert.equal(
      getNodes2().find((n) => n.props?.["data-testid"] === "intake-step2-provider").props.value,
      "ctv",
    );
    const ctvLockedNode = getNodes2().find(
      (n) => n.props?.["data-testid"] === "intake-step2-collaborator",
    );
    assert.equal(ctvLockedNode.props.disabled, true);
    assert.equal(ctvLockedNode.props.value, "CTV Ngoài Danh Mục (CTV_OUT)");
    assert.equal(ctvLockedNode.props["data-selected-value"], "CTV_OUT");

    // Change target project to PRJ_GAMMA -> only Home 1 (PRJ_ALPHA) remains -> auto-selects Home 1 & Vendor
    const prjCombo2 = getNodes2().find((n) => n.props?.["data-testid"] === "intake-step2-project");
    prjCombo2.props.onFocus();
    await mount2.flush();
    getNodes2().find((n) => n.props?.["data-option-value"] === "PRJ_GAMMA").props.onClick();
    await mount2.flush();
    assert.equal(
      getNodes2().find((n) => n.props?.["data-testid"] === "intake-step2-provider").props.value,
      "vendor",
    );
    assert.equal(
      getNodes2().find((n) => n.props?.["data-testid"] === "intake-step2-recruiter").props["data-selected-value"],
      REC_VENDOR_OUT,
    );

    // Switch target project back to PRJ_BETA, select Home 2 (CTV), and submit -> sends CTV payload
    getNodes2().find((n) => n.props?.["data-testid"] === "intake-step2-project").props.onFocus();
    await mount2.flush();
    getNodes2().find((n) => n.props?.["data-option-value"] === PROJECT_B).props.onClick();
    await mount2.flush();
    getNodes2()
      .find((n) => n.props?.["data-testid"] === "intake-step2-loan-home-select")
      .props.onChange({ currentTarget: { value: HOME_2_ID } });
    await mount2.flush();
    await getNodes2().find((n) => n.type === "form").props.onSubmit({ preventDefault() {} });
    await mount2.flush();
    assert.equal(zeroLockAttachPayloads.length, 1);
    assert.equal(zeroLockAttachPayloads[0].provider_type, "ctv");
    assert.equal(zeroLockAttachPayloads[0].recruiter_id, REC_HRP_ID);
    assert.equal(zeroLockAttachPayloads[0].collaborator_id, "CTV_OUT");
    assert.equal(zeroLockAttachPayloads[0].loan_home_entry_id, HOME_2_ID);
    assert.equal(zeroLockAttachPayloads[0].loan_counts_for_recruitment_kpi, false);

    // 2f-3: F5 sessionStorage restore syncs stale Step 2 fields to locked home candidate
    storageMap.clear();
    storageMap.set(
      "hrp_direct_entry_worker_intake_draft_v1",
      JSON.stringify({
        schemaVersion: 1,
        step: 2,
        cccdInput: "001234567999",
        createForm: {
          display_name: "",
          date_of_birth: "",
          gender: "",
          phone: "",
          address: "",
          national_id_issued_at: "",
        },
        step1IdempotencyKey: null,
        step1PayloadDigest: null,
        step1Indeterminate: false,
        step1JustCreated: false,
        selectedProfile: {
          worker_id: ZERO_LOCK_WORKER_ID,
          worker_code: "NLD-0004999",
          identity_status: "VERIFIED",
          display_name: "Trần Tăng Cường",
          date_of_birth: "1994-05-01",
          gender: "MALE",
          phone: "09****9999",
          phone_masked: true,
          address: null,
          national_id_kind: "CCCD_12",
          national_id: null,
          national_id_masked: "001******999",
          cccd_ref: "ref-zero-lock",
          national_id_issued_at: null,
          national_id_issued_place: null,
          version: 1,
          cccd_locked: true,
          created_at: "2026-12-01T00:00:00.000Z",
          updated_at: "2026-12-01T00:00:00.000Z",
          allowed_actions: {
            can_intake_edit: false,
            can_privileged_edit: false,
            can_privileged_edit_cccd: false,
            can_attach_project: true,
          },
          episode_count: 2,
          active_episodes: [],
          loan_home_candidates: zeroLockCandidates,
        },
        step2Form: {
          ...baseStep2Form,
          project_id: PROJECT_B,
          provider_type: "hrp",
          recruiter_id: "stale-recruiter-id",
          collaborator_id: "",
          assignment_kind: "TEMPORARY_LOAN",
          loan_home_entry_id: HOME_2_ID,
          loan_counts_for_recruitment_kpi: false,
        },
        step2IdempotencyKey: null,
        step2PayloadDigest: null,
        step2Indeterminate: false,
        step2TargetSubmissionState: null,
        updatedAt: "2026-12-11T00:00:00.000Z",
      }),
    );
    const mountRestore = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-11",
      catalog: catalogWithGamma,
      capabilities: ["entry_create"],
    });
    const getRestoreNodes = () => collectNodes(mountRestore.inst.tree);
    assert.equal(
      getRestoreNodes().find((n) => n.props?.["data-testid"] === "intake-step2-provider").props.value,
      "ctv",
    );
    assert.equal(
      getRestoreNodes().find((n) => n.props?.["data-testid"] === "intake-step2-recruiter").props["data-selected-value"],
      REC_HRP_ID,
    );
    assert.equal(
      getRestoreNodes().find((n) => n.props?.["data-testid"] === "intake-step2-collaborator").props["data-selected-value"],
      "CTV_OUT",
    );
    assert.equal(
      getRestoreNodes().find((n) => n.props?.["data-testid"] === "intake-step2-collaborator").props.disabled,
      true,
    );
    assert.ok(
      getRestoreNodes().find((n) => n.props?.["data-testid"] === "intake-step2-loan-locked-recruiter-hint"),
    );

    // 2g. PR #132 Borrowed CCCD: zero borrowed_reason, Step 1 no-own-CCCD create, Step 2 checkbox + 2 mandatory inputs + validation + clear on uncheck
    assert.doesNotMatch(component, /borrowed_reason/);
    const borrowedHelpersSrc = readFileSync(new URL("./borrowed-cccd-helpers.ts", import.meta.url), "utf8");
    assert.doesNotMatch(borrowedHelpersSrc, /borrowed_reason/);
    assert.match(component, /data-testid="intake-step2-borrowed-checkbox"/);
    assert.match(component, /data-testid="intake-step2-borrowed-name"/);
    assert.match(component, /data-testid="intake-step2-borrowed-cccd"/);
    assert.match(
      component,
      /aria-describedby="intake-step2-borrowed-note"/,
    );

    const {
      BORROWED_CCCD_HELPER_NOTE,
      formatBorrowedCccdBadge,
      validateBorrowedCccdFields,
    } = req(path.join(repoRoot, "src/components/direct-entry/borrowed-cccd-helpers.ts"));
    assert.equal(
      BORROWED_CCCD_HELPER_NOTE,
      "Giữ nguyên tên thật của NLĐ ở mục trên; nhập họ tên & số CCCD 12 số của người cho mượn để hệ thống tự khớp công/lương dự án.",
    );
    assert.equal(
      formatBorrowedCccdBadge("Nguyễn Văn A", "***7890"),
      "Mượn CCCD: Nguyễn Văn A (***7890)",
    );
    assert.equal(
      formatBorrowedCccdBadge("Nguyễn Văn A", null, "001234567890"),
      "Mượn CCCD: Nguyễn Văn A (***7890)",
    );
    assert.deepEqual(
      validateBorrowedCccdFields({
        isBorrowedId: false,
        holderFullName: "Stale Name",
        holderCccd: "001234567890",
      }),
      {
        ok: true,
        is_borrowed_id: false,
        borrowed_holder_full_name: null,
        borrowed_holder_cccd: null,
      },
    );
    assert.equal(
      validateBorrowedCccdFields({
        isBorrowedId: true,
        holderFullName: "   ",
        holderCccd: "001234567890",
      }).ok,
      false,
    );
    assert.equal(
      validateBorrowedCccdFields({
        isBorrowedId: true,
        holderFullName: "Nguyễn Văn A",
        holderCccd: "12345",
      }).ok,
      false,
    );
    assert.equal(
      validateBorrowedCccdFields({
        isBorrowedId: true,
        holderFullName: "Nguyễn Văn A",
        holderCccd: "000000000000",
      }).ok,
      false,
    );
    assert.deepEqual(
      validateBorrowedCccdFields({
        isBorrowedId: true,
        holderFullName: "  Nguyễn   Văn A ",
        holderCccd: "0012 3456 7890",
      }),
      {
        ok: true,
        is_borrowed_id: true,
        borrowed_holder_full_name: "Nguyễn Văn A",
        borrowed_holder_cccd: "001234567890",
      },
    );

    // Behavioral: Step 1 create without own CCCD -> Step 2 borrowed checkbox pre-checked -> validation -> valid submit -> uncheck clears fields
    storageMap.clear();
    const BORROWED_WORKER_B_ID = "12121212-3434-4567-8901-232323232323";
    const createdPayloads = [];
    const borrowedAttachPayloads = [];
    const prevFetchBorrowed = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u === "/api/direct-entry/worker-profiles" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        createdPayloads.push(body);
        return Response.json(
          {
            ok: true,
            outcome: "CREATED",
            created: true,
            replayed: false,
            worker_id: BORROWED_WORKER_B_ID,
            worker_code: "NLD-0009001",
            profile: {
              worker_id: BORROWED_WORKER_B_ID,
              worker_code: "NLD-0009001",
              identity_status: "LEGACY_UNVERIFIED",
              display_name: body.display_name,
              date_of_birth: null,
              gender: null,
              phone: null,
              address: null,
              national_id_kind: null,
              national_id: null,
              national_id_masked: null,
              cccd_ref: null,
              national_id_issued_at: null,
              national_id_issued_place: null,
              version: 1,
              cccd_locked: false,
              created_at: "2026-12-20T00:00:00.000Z",
              updated_at: "2026-12-20T00:00:00.000Z",
              allowed_actions: {
                can_intake_edit: true,
                can_privileged_edit: false,
                can_privileged_edit_cccd: false,
                can_attach_project: true,
              },
              episode_count: 0,
              active_episodes: [],
              loan_home_candidates: [],
            },
          },
          { status: 201 },
        );
      }
      if (
        u === `/api/direct-entry/worker-profiles/${BORROWED_WORKER_B_ID}/projects` &&
        init?.method === "POST"
      ) {
        const body = JSON.parse(String(init.body));
        borrowedAttachPayloads.push(body);
        return Response.json(
          {
            ok: true,
            outcome: "CREATED",
            created: true,
            replayed: false,
            worker_id: BORROWED_WORKER_B_ID,
            worker_code: "NLD-0009001",
            entry_id: "34343434-5656-4789-8901-454545454545",
            employee_code: "hrp-2026-009001",
            submission_id: "56565656-7878-4901-8234-676767676767",
            submission_state: "SUBMITTED",
            project_id: body.project_id,
            first_work_date: body.first_work_date,
            visible: true,
            intake_confirmation_status: "CONFIRMED",
            is_borrowed_id: body.is_borrowed_id === true,
            borrowed_holder_full_name: body.borrowed_holder_full_name ?? null,
            borrowed_holder_cccd_masked: body.borrowed_holder_cccd
              ? `***${String(body.borrowed_holder_cccd).slice(-4)}`
              : null,
          },
          { status: 200 },
        );
      }
      return prevFetchBorrowed(url, init);
    };

    const borrowedMount = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-20",
      catalog: fakeCatalog,
      capabilities: ["entry_create"],
      initialProjectId: PROJECT_B,
    });
    const getBorrowedNodes = () => collectNodes(borrowedMount.inst.tree);

    // Toggle Step 1 "Mượn CCCD (NLĐ chưa có CCCD riêng)" -> form opens without requiring own CCCD
    const noOwnToggle = getBorrowedNodes().find(
      (n) => n.props?.["data-testid"] === "intake-step1-no-own-cccd-checkbox",
    );
    assert.ok(noOwnToggle);
    assert.equal(noOwnToggle.props.checked, false);
    noOwnToggle.props.onChange({ currentTarget: { checked: true } });
    await borrowedMount.flush();

    const noOwnForm = getBorrowedNodes().find(
      (n) => n.props?.["data-testid"] === "intake-create-without-cccd-form",
    );
    assert.ok(noOwnForm, "Step 1 create-without-own-CCCD form must render when toggled");
    const noOwnNameInput = getBorrowedNodes().find(
      (n) => n.props?.["data-testid"] === "intake-create-no-cccd-name-input",
    );
    noOwnNameInput.props.onChange({ currentTarget: { value: "Trần Thị B" } });
    await borrowedMount.flush();
    await getBorrowedNodes()
      .find((n) => n.props?.["data-testid"] === "intake-create-without-cccd-form")
      .props.onSubmit({ preventDefault() {} });
    await borrowedMount.flush();

    assert.equal(createdPayloads.length, 1);
    assert.equal(createdPayloads[0].national_id, null);
    assert.equal(createdPayloads[0].allow_without_national_id, true);
    assert.equal(createdPayloads[0].display_name, "Trần Thị B");

    // Continue to Step 2 -> Mượn CCCD checkbox is pre-checked with 2 mandatory inputs & zero reason fields
    getBorrowedNodes()
      .find((n) => n.props?.["data-testid"] === "intake-continue-step2-btn")
      .props.onClick();
    await borrowedMount.flush();

    const step2BorrowedCheckbox = () =>
      getBorrowedNodes().find((n) => n.props?.["data-testid"] === "intake-step2-borrowed-checkbox");
    assert.equal(step2BorrowedCheckbox().props.checked, true);
    assert.ok(
      getBorrowedNodes().find((n) => n.props?.["data-testid"] === "intake-step2-borrowed-name"),
    );
    assert.ok(
      getBorrowedNodes().find((n) => n.props?.["data-testid"] === "intake-step2-borrowed-cccd"),
    );
    assert.ok(textOf(borrowedMount.inst.tree).includes(BORROWED_CCCD_HELPER_NOTE));

    // Fill Step 2 required provider + recruiter
    getBorrowedNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-provider")
      .props.onChange({ currentTarget: { value: "hrp" } });
    await borrowedMount.flush();
    getBorrowedNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-recruiter")
      .props.onFocus();
    await borrowedMount.flush();
    getBorrowedNodes()
      .find((n) => n.props?.["data-option-value"] === REC_HRP_ID)
      .props.onClick();
    await borrowedMount.flush();

    // Missing borrowed holder name -> blocked client-side
    await getBorrowedNodes().find((n) => n.type === "form").props.onSubmit({ preventDefault() {} });
    await borrowedMount.flush();
    assert.equal(borrowedAttachPayloads.length, 0);
    assert.ok(textOf(borrowedMount.inst.tree).includes("Vui lòng nhập Họ tên người cho mượn CCCD."));

    // Invalid 5-digit borrowed CCCD -> blocked client-side
    getBorrowedNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-borrowed-name")
      .props.onChange({ currentTarget: { value: "Nguyễn Văn A" } });
    getBorrowedNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-borrowed-cccd")
      .props.onChange({ currentTarget: { value: "12345" } });
    await borrowedMount.flush();
    await getBorrowedNodes().find((n) => n.type === "form").props.onSubmit({ preventDefault() {} });
    await borrowedMount.flush();
    assert.equal(borrowedAttachPayloads.length, 0);
    assert.ok(
      textOf(borrowedMount.inst.tree).includes(
        "Số CCCD người cho mượn phải gồm đúng 12 chữ số hợp lệ",
      ),
    );

    // Unchecking clears both inputs; re-checking starts empty
    step2BorrowedCheckbox().props.onChange({ currentTarget: { checked: false } });
    await borrowedMount.flush();
    assert.equal(
      getBorrowedNodes().find((n) => n.props?.["data-testid"] === "intake-step2-borrowed-name"),
      undefined,
    );
    step2BorrowedCheckbox().props.onChange({ currentTarget: { checked: true } });
    await borrowedMount.flush();
    assert.equal(
      getBorrowedNodes().find((n) => n.props?.["data-testid"] === "intake-step2-borrowed-name").props.value,
      "",
    );
    assert.equal(
      getBorrowedNodes().find((n) => n.props?.["data-testid"] === "intake-step2-borrowed-cccd").props.value,
      "",
    );

    // Fill valid holder name + 12-digit CCCD with leading zero -> submits cleanly & renders badge
    getBorrowedNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-borrowed-name")
      .props.onChange({ currentTarget: { value: "Nguyễn Văn A" } });
    getBorrowedNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step2-borrowed-cccd")
      .props.onChange({ currentTarget: { value: "001234567890" } });
    await borrowedMount.flush();
    await getBorrowedNodes().find((n) => n.type === "form").props.onSubmit({ preventDefault() {} });
    await borrowedMount.flush();

    assert.equal(borrowedAttachPayloads.length, 1);
    assert.equal(borrowedAttachPayloads[0].is_borrowed_id, true);
    assert.equal(borrowedAttachPayloads[0].borrowed_holder_full_name, "Nguyễn Văn A");
    assert.equal(borrowedAttachPayloads[0].borrowed_holder_cccd, "001234567890");
    assert.equal("borrowed_reason" in borrowedAttachPayloads[0], false);
    const successBadge = getBorrowedNodes().find(
      (n) => n.props?.["data-testid"] === "intake-step2-success-borrowed-badge",
    );
    assert.ok(successBadge);
    assert.equal(textOf(successBadge), "Mượn CCCD: Nguyễn Văn A (***7890)");

    // PR #134: Out-of-scope redacted profile hides "Sửa thông tin cá nhân", explains redaction, and allows proceeding to Step 2
    const REDACTED_WORKER_ID = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
    const REDACTED_CCCD = "026207009731";
    const prevFetchRedacted = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u === "/api/direct-entry/worker-profiles/lookup" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        if (body.national_id === REDACTED_CCCD) {
          return Response.json(
            {
              ok: true,
              status: "EXISTING_PROFILE",
              cccd_ref: "ref-redacted-134",
              national_id: REDACTED_CCCD,
              national_id_masked: "026******731",
              reconciliation: null,
              profile: {
                worker_id: REDACTED_WORKER_ID,
                worker_code: "NLD-0003853",
                identity_status: "VERIFIED",
                display_name: "Hồ Văn Minh",
                date_of_birth: null,
                gender: "MALE",
                phone: "096****248",
                phone_masked: true,
                pii_redacted: true,
                address: null,
                national_id_kind: "CCCD_12",
                national_id: REDACTED_CCCD,
                national_id_masked: "026******731",
                cccd_ref: "ref-redacted-134",
                national_id_issued_at: null,
                national_id_issued_place: null,
                version: 2,
                cccd_locked: true,
                created_at: "2026-12-01T00:00:00.000Z",
                updated_at: "2026-12-01T00:00:00.000Z",
                allowed_actions: {
                  can_intake_edit: false,
                  can_privileged_edit: false,
                  can_privileged_edit_cccd: false,
                  can_attach_project: true,
                },
                episode_count: 0,
                active_episodes: [],
                loan_home_candidates: [],
                active_other_projects: [
                  {
                    entry_id: "99999999-8888-4777-8666-555555555555",
                    project_id: "PRJ_VAL",
                    project_name: "Công Ty Tnhh Valuetronics Việt Nam",
                    first_work_date: "2026-12-01",
                  },
                ],
              },
            },
            { status: 200 },
          );
        }
      }
      return prevFetchRedacted(url, init);
    };

    const redactedMount = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-21",
      catalog: fakeCatalog,
      capabilities: ["entry_create"],
      initialProjectId: PROJECT_B,
    });
    const getRedactedNodes = () => collectNodes(redactedMount.inst.tree);
    getRedactedNodes()
      .find((n) => n.props?.["data-testid"] === "intake-cccd-input")
      .props.onChange({ currentTarget: { value: REDACTED_CCCD } });
    await redactedMount.flush();

    assert.equal(
      getRedactedNodes().find((n) => n.props?.["data-testid"] === "intake-inline-edit-btn"),
      undefined,
      "PR #134: out-of-scope redacted profile must hide Sửa thông tin cá nhân button",
    );
    const redactedHint = getRedactedNodes().find(
      (n) => n.props?.["data-testid"] === "intake-existing-pii-redacted-hint",
    );
    assert.ok(redactedHint, "PR #134: must show redacted cross-project profile explanation");
    assert.ok(textOf(redactedHint).includes("Hồ sơ đã có tại dự án khác"));
    assert.ok(textOf(redactedMount.inst.tree).includes("Đã ẩn (khác dự án)"));
    const useExistingBtn = getRedactedNodes().find(
      (n) => n.props?.["data-testid"] === "intake-use-existing-btn",
    );
    assert.ok(
      useExistingBtn,
      "PR #134: Dùng hồ sơ này button must remain available for cross-project attach",
    );

    // PR #134: Step 2 keeps transfer warning ("Lưu ý chuyển dự án") via active_other_projects
    // while hiding Temporary Loan radio selector when loan_home_candidates is empty.
    useExistingBtn.props.onClick();
    await redactedMount.flush();
    const step2Text = textOf(redactedMount.inst.tree);
    assert.ok(step2Text.includes("Lưu ý chuyển dự án:"));
    assert.ok(step2Text.includes("Công Ty Tnhh Valuetronics Việt Nam"));
    assert.equal(
      getRedactedNodes().find((n) => n.props?.["data-testid"] === "intake-step2-assignment-kind-group"),
      undefined,
      "PR #134: Temporary Loan radio selector must stay hidden when loan_home_candidates is []",
    );

    // PR #135: Borrower own CCCD (optional) + DdmmDateInput quick calendar picker
    const ownCccdCreatedPayloads = [];
    const OWN_CCCD_BORROWER = "026308007788";
    const OWN_CCCD_WORKER_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const prevFetchOwnCccd = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      const u = String(url);
      if (u === "/api/direct-entry/worker-profiles" && init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        ownCccdCreatedPayloads.push(body);
        return Response.json(
          {
            ok: true,
            outcome: "CREATED",
            created: true,
            replayed: false,
            worker_id: OWN_CCCD_WORKER_ID,
            worker_code: "NLD-0009002",
            profile: {
              worker_id: OWN_CCCD_WORKER_ID,
              worker_code: "NLD-0009002",
              identity_status: "PENDING_VERIFICATION",
              display_name: body.display_name,
              date_of_birth: body.date_of_birth ?? null,
              gender: body.gender ?? null,
              phone: body.phone ?? null,
              address: body.address ?? null,
              national_id_kind: "CCCD_12",
              national_id: body.national_id,
              national_id_masked: "026******788",
              cccd_ref: "ref-own-135",
              national_id_issued_at: null,
              national_id_issued_place: null,
              version: 1,
              cccd_locked: false,
              created_at: "2026-12-22T00:00:00.000Z",
              updated_at: "2026-12-22T00:00:00.000Z",
              allowed_actions: {
                can_intake_edit: true,
                can_privileged_edit: false,
                can_privileged_edit_cccd: false,
                can_attach_project: true,
              },
              episode_count: 0,
              active_episodes: [],
              loan_home_candidates: [],
            },
          },
          { status: 201 },
        );
      }
      return prevFetchOwnCccd(url, init);
    };

    globalThis.window.sessionStorage = {
      getItem: () => null,
      setItem() {},
      removeItem() {},
    };
    const ownCccdMount = await mountComponent(WorkerIntakeTwoStep, {
      today: "2026-12-22",
      catalog: fakeCatalog,
      capabilities: ["entry_create"],
      initialProjectId: PROJECT_B,
    });
    const getOwnNodes = () => collectNodes(ownCccdMount.inst.tree);
    getOwnNodes()
      .find((n) => n.props?.["data-testid"] === "intake-step1-no-own-cccd-checkbox")
      .props.onChange({ currentTarget: { checked: true } });
    await ownCccdMount.flush();

    // VnDateField receives rounded className + showCalendarButton + data-testid and commits date cleanly
    const dobNode = getOwnNodes().find(
      (n) => n.props?.["data-testid"] === "intake-create-no-cccd-dob",
    );
    assert.ok(dobNode, "PR #135: borrow form must wire VnDateField with data-testid & className");
    assert.ok(dobNode.props.className, "PR #135: VnDateField must receive input className");
    assert.equal(dobNode.props.showCalendarButton, true);
    dobNode.props.onChange("2009-05-15");
    await ownCccdMount.flush();

    // Fill name + invalid partial own CCCD -> blocked client-side
    getOwnNodes()
      .find((n) => n.props?.["data-testid"] === "intake-create-no-cccd-name-input")
      .props.onChange({ currentTarget: { value: "Nguyễn Thiếu Tuổi" } });
    getOwnNodes()
      .find((n) => n.props?.["data-testid"] === "intake-create-no-cccd-own-cccd-input")
      .props.onChange({ currentTarget: { value: "12345" } });
    await ownCccdMount.flush();
    await getOwnNodes()
      .find((n) => n.props?.["data-testid"] === "intake-create-without-cccd-form")
      .props.onSubmit({ preventDefault() {} });
    await ownCccdMount.flush();
    assert.equal(ownCccdCreatedPayloads.length, 0);
    assert.ok(textOf(ownCccdMount.inst.tree).includes("Số CCCD riêng của NLĐ phải gồm đúng 12 chữ số"));

    // Valid 12-digit own CCCD -> creates profile with own national_id (no allow_without_national_id) & pre-checks Step 2 borrowed CCCD
    getOwnNodes()
      .find((n) => n.props?.["data-testid"] === "intake-create-no-cccd-own-cccd-input")
      .props.onChange({ currentTarget: { value: OWN_CCCD_BORROWER } });
    await ownCccdMount.flush();
    await getOwnNodes()
      .find((n) => n.props?.["data-testid"] === "intake-create-without-cccd-form")
      .props.onSubmit({ preventDefault() {} });
    await ownCccdMount.flush();

    assert.equal(ownCccdCreatedPayloads.length, 1);
    assert.equal(ownCccdCreatedPayloads[0].national_id, OWN_CCCD_BORROWER);
    assert.equal("allow_without_national_id" in ownCccdCreatedPayloads[0], false);
    assert.match(String(ownCccdCreatedPayloads[0].date_of_birth), /^\d{4}-\d{2}-\d{2}$/);
    getOwnNodes()
      .find((n) => n.props?.["data-testid"] === "intake-continue-step2-btn")
      .props.onClick();
    await ownCccdMount.flush();
    assert.equal(
      getOwnNodes().find((n) => n.props?.["data-testid"] === "intake-step2-borrowed-checkbox").props.checked,
      true,
      "PR #135: Step 2 Mượn CCCD must still be pre-checked when borrower has own CCCD",
    );
  } finally {
    for (const inst of mounts) {
      inst.unmounted = true;
      for (const cleanup of [...inst.cleanups]) cleanup();
    }
    delete req.cache[intakePath];
    Module._load = origLoad;
    Module._extensions[".ts"] = origTs;
    Module._extensions[".tsx"] = origTsx;
    globalThis.fetch = origFetch;
    globalThis.window = origWindow;
  }
});
