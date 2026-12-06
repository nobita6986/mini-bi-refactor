import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");

test("direct-entry route checks the strict server feature gate before rendering the UI", () => {
  const gateIndex = source.indexOf("isDirectEntryUiEnabled(process.env.DIRECT_ENTRY_UI_ENABLED)");
  const notFoundIndex = source.indexOf("notFound()", gateIndex);
  const renderIndex = source.indexOf("<DirectEntryShell");
  assert.ok(gateIndex >= 0);
  assert.ok(notFoundIndex > gateIndex);
  assert.ok(renderIndex > notFoundIndex);
  assert.match(source, /export const dynamic = "force-dynamic"/);
});

test("direct-entry route reads async headers/searchParams, preserves safe login next, and forwards project_id/worker_id", () => {
  assert.match(source, /import \{ headers \} from "next\/headers"/);
  assert.match(source, /searchParams\?: Promise<Record<string, string \| string\[\] \| undefined>>/);
  assert.match(source, /resolveSafeAuthDestination/);
  assert.match(source, /await Promise\.all\(\[\s*headers\(\)/);
  assert.match(source, /redirect\(`\/login\?next=\$\{encodeURIComponent\(safeNext\)\}`\)/);
  assert.match(source, /initialProjectId=\{initialProjectId\}/);
  assert.match(source, /initialWorkerId=\{initialWorkerId\}/);
  assert.match(source, /canManageWorkerReviewHolds\(projection\)/);
  assert.match(source, /canManageReviewHolds=\{canManageReviewHolds\}/);
});
