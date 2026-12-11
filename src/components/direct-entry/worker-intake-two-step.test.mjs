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
  assert.match(component, /<DdmmDateInput/);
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

test("Req 3 Step 2: separate Người tuyển / Vendor and CTV selects with HRP-first gating, source-switch clearing, and exact payload", () => {
  assert.doesNotMatch(component, /selfRecruiterSuggestion/);
  assert.doesNotMatch(component, /selfHrpRecruiterId/);
  assert.match(component, /data-testid="intake-step2-provider"/);
  assert.match(component, /data-testid="intake-step2-recruiter"/);
  assert.match(component, /data-testid="intake-step2-collaborator"/);

  // Recruiter placeholder for each provider_type & clearing collaborator_id when recruiter_id is cleared
  assert.match(component, /Chọn nguồn tuyển trước/);
  assert.match(component, /Chọn nhân viên HRP/);
  assert.match(component, /Chọn Vendor/);
  assert.match(component, /Chọn nhân viên HRP phụ trách/);
  assert.match(component, /collaborator_id:\s*value === "" \? "" : curr\.step2Form\.collaborator_id/);

  // CTV select strictly gated on recruiter_id (HRP-first rule)
  assert.match(
    component,
    /data-testid="intake-step2-collaborator"[\s\S]*?disabled=\{step2Busy \|\| !draft\.step2Form\.recruiter_id\}/,
  );
  assert.match(
    component,
    /!draft\.step2Form\.recruiter_id\s*\?\s*"Chọn nhân viên HRP phụ trách trước"\s*:\s*"Chọn CTV"/,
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
  assert.match(component, /Vui lòng chọn Nguồn tuyển \(HRP \/ Vendor \/ CTV\)\./);
  assert.match(component, /Vui lòng chọn nhân viên HRP phụ trách trước\./);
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

  assert.match(shell, /initialProjectId\?: string;\s*initialWorkerId\?: string;/);
  assert.match(shell, /canManageReviewHolds\?: boolean;/);
  assert.match(shell, /<DirectEntryLive[\s\S]*?initialProjectId=\{initialProjectId\}[\s\S]*?initialWorkerId=\{initialWorkerId\}[\s\S]*?canManageReviewHolds=\{canManageReviewHolds\}/);

  assert.match(live, /actor\.can_manage_worker_review_holds === true/);
  assert.doesNotMatch(live, /canManageWorkerReviewHolds\(/);
  assert.match(live, /effectiveCanManageReviewHolds/);
  assert.match(live, /const \[workspaceMode, setWorkspaceMode\] = useState<"two-step" \| "legacy">\("two-step"\)/);
  assert.match(live, /const excelCatalogFor = useCallback\(\s*\(date: string\) => catalogs\[date\] \?\? currentCatalog \?\? undefined,\s*\[catalogs, currentCatalog\],?\s*\)/);
  assert.match(live, /<WorkerIntakeTwoStep[\s\S]*?canManageReviewHolds=\{effectiveCanManageReviewHolds\}[\s\S]*?initialProjectId=\{initialProjectId\}[\s\S]*?initialWorkerId=\{initialWorkerId\}[\s\S]*?onSaved=\{handleWorkerIntakeSaved\}[\s\S]*?onRefreshSession=\{refreshSessionCapabilities\}/);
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

test("Temporary Loan Step 2 UI exposes 2-option assignment selector, HRP-only guard, and home project selector", () => {
  assert.match(component, /data-testid="intake-step2-assignment-kind-group"/);
  assert.match(component, /data-testid="intake-step2-assignment-standard"/);
  assert.match(component, /data-testid="intake-step2-assignment-loan"/);
  assert.match(component, /data-testid="intake-step2-loan-home-select"/);
  assert.match(component, /Điều động tăng cường \/ Lương ngày \(giữ biên chế dự án cũ\)/);
  assert.match(component, /loan_home_candidates/);
});
