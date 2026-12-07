import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function read(relative) {
  return readFileSync(new URL(relative, import.meta.url), "utf8");
}

function codeOnly(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const dialog = read("./worker-profile-excel-import-dialog.tsx");
const dialogCode = codeOnly(dialog);
const css = read("./worker-profile-excel-import-dialog.module.css");
const client = read("../../lib/direct-entry/worker-profile-batch-client.ts");

test("exports WorkerProfileExcelImportDialog with the exact prop contract locked with p5-intake", () => {
  assert.match(dialog, /export type WorkerProfileExcelImportDialogProps = \{/);
  assert.match(dialog, /open: boolean;/);
  assert.match(dialog, /onOpenChange: \(open: boolean\) => void;/);
  assert.match(dialog, /referenceDate: string;/);
  assert.match(dialog, /ensureCatalog: \(date: string\) => Promise<DraftCatalog>;/);
  assert.match(dialog, /catalogFor: \(date: string\) => DraftCatalog \| null \| undefined;/);
  assert.match(dialog, /capabilities: readonly string\[\];/);
  assert.match(dialog, /defaultProjectId\?: string;/);
  assert.match(dialog, /onSaved\?: \(result: WorkerBatchCommitResponse\) => void;/);
  assert.match(dialog, /export function WorkerProfileExcelImportDialog\(/);
});

test("uses server batch-preview & batch-commit endpoints with stable Idempotency-Key (never legacy batch endpoints)", () => {
  assert.match(dialogCode, /postWorkerBatchPreview\(/);
  assert.match(dialogCode, /postWorkerBatchCommit\(/);
  assert.match(dialogCode, /workerBatchIntentDigest\(/);
  assert.match(dialogCode, /resolveIntentKey\(/);
  assert.match(dialogCode, /clearIntentKey\(/);
  assert.match(client, /"\/api\/direct-entry\/worker-profiles\/batch-preview"/);
  assert.match(client, /"\/api\/direct-entry\/worker-profiles\/batch-commit"/);
  assert.equal(dialogCode.includes("postFullProfileBatch"), false);
  assert.equal(dialogCode.includes("/api/direct-entry/batches"), false);
});

test("supports .xlsx upload, template download, paste, AT-10 server preflight badges, inline edit, and partial atomic commit", () => {
  assert.match(dialog, /data-testid="batch-download-template"/);
  assert.match(dialog, /data-testid="batch-upload-xlsx"/);
  assert.match(dialog, /data-testid="batch-paste-textarea"/);
  assert.match(dialog, /data-testid="batch-run-preview"/);
  assert.match(dialog, /data-testid="batch-select-all-valid"/);
  assert.match(dialog, /data-testid=\{`batch-inline-editor-\$\{draft\.rowIndex\}`\}/);
  assert.match(dialog, /data-testid="batch-commit-draft"/);
  assert.match(dialog, /data-testid="batch-commit-submitted"/);
  assert.match(dialog, /data-testid="batch-commit-retry"/);
  assert.match(dialog, /Lưu nháp các dòng hợp lệ/);
  assert.match(dialog, /Gửi chính thức các dòng hợp lệ/);
  assert.match(dialog, /Chờ xác nhận/);
  assert.match(client, /"Dùng hồ sơ đã có"/);
  assert.match(client, /"Tạo hồ sơ mới"/);
  assert.match(client, /"Cần đối chiếu"/);
  assert.match(client, /"Đã có đợt này"/);
  assert.match(client, /"CCCD không hợp lệ"/);
});

test("enforces zero PII leaks, zero console logging, zero client storage, and zero authority fields in dialog", () => {
  assert.doesNotMatch(dialog, /console\.(?:log|error|warn|info|debug)\(/);
  assert.doesNotMatch(client, /console\.(?:log|error|warn|info|debug)\(/);
  for (const forbidden of [
    "dangerouslySetInnerHTML",
    "localStorage.",
    "sessionStorage.",
    "indexedDB.",
    "document.cookie",
    "JSON.stringify",
    "app_user_id",
    "auth_subject",
  ]) {
    assert.equal(dialogCode.includes(forbidden), false, `dialog must not contain ${forbidden}`);
  }
});

test("CSS module provides responsive mobile <768px card layout and safe-area sticky footer", () => {
  assert.match(css, /\.desktopTableWrap \{/);
  assert.match(css, /\.mobileCardList \{/);
  assert.match(css, /@media \(max-width: 767px\) \{[\s\S]*\.desktopTableWrap \{\s*display: none;\s*\}/);
  assert.match(css, /@media \(max-width: 767px\) \{[\s\S]*\.mobileCardList \{\s*display: grid;\s*\}/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /\.badgeGroup \{[\s\S]*flex-wrap: wrap;/);
  assert.match(css, /\.footer \{[\s\S]*position: sticky;/);
});

test("P1 #1 & P2 regressions: skips post-commit auto-preview on re-render and preserves raw inline date text", () => {
  assert.match(dialogCode, /batchPreviewInputKey\(previewableInputs\)/);
  assert.match(dialogCode, /shouldAutoRunBatchPreview\(\{\s*open,\s*hasCommitResult,\s*previewKey\s*\}\)/);
  assert.match(dialogCode, /\}, \[hasCommitResult, open, previewKey, runServerPreview\]\);/);
  assert.doesNotMatch(dialogCode, /\}, \[open, previewableInputs, runServerPreview\]\);/);
  assert.match(dialogCode, /if \(outcome\.ok\) \{\s*previewAbortRef\.current\?\.abort\(\);/);
  assert.doesNotMatch(dialogCode, /type="date"/);
  assert.match(dialogCode, /value=\{draft\.firstWorkDateRaw \|\| draft\.firstWorkDate\}/);
  assert.match(dialogCode, /value=\{draft\.leaveDateRaw\}/);
  assert.match(dialogCode, /normalizePasteDate\(raw\)/);
  assert.match(dialog, /có riêng cột Mã NLĐ và Mã đợt\)/);
  assert.doesNotMatch(dialog, /Mã đợt cũ/);
});
