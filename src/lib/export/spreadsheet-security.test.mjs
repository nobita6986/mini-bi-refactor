import assert from "node:assert/strict";
import test from "node:test";

import {
  buildStandardXlsxDownloadHeaders,
  neutralizeSpreadsheetCell,
  SPREADSHEET_FORMULA_TRIGGER_RE,
  STANDARD_XLSX_DOWNLOAD_HEADERS,
  XLSX_CONTENT_TYPE,
} from "./spreadsheet-security.ts";

test("neutralizeSpreadsheetCell handles nullish, normal, Vietnamese, and multiline text safely", () => {
  assert.equal(neutralizeSpreadsheetCell(null), "");
  assert.equal(neutralizeSpreadsheetCell(undefined), "");
  assert.equal(neutralizeSpreadsheetCell(""), "");
  assert.equal(neutralizeSpreadsheetCell("Nguyễn Văn A"), "Nguyễn Văn A");
  assert.equal(neutralizeSpreadsheetCell("0912345678"), "0912345678");
  assert.equal(neutralizeSpreadsheetCell("— (Ngoài phạm vi)"), "— (Ngoài phạm vi)");
  assert.equal(neutralizeSpreadsheetCell("line1\nline2"), "line1\nline2");
  assert.equal(neutralizeSpreadsheetCell(42), "42");
  assert.equal(neutralizeSpreadsheetCell(true), "true");
});

test("neutralizeSpreadsheetCell strips unsafe control chars and neutralizes formula triggers on raw and cleaned/trimmed values", () => {
  assert.equal(neutralizeSpreadsheetCell("=1+1"), "'=1+1");
  assert.equal(neutralizeSpreadsheetCell("+SUM(A1:A2)"), "'+SUM(A1:A2)");
  assert.equal(neutralizeSpreadsheetCell("-100"), "'-100");
  assert.equal(neutralizeSpreadsheetCell(-5), "'-5");
  assert.equal(neutralizeSpreadsheetCell("@HYPERLINK()"), "'@HYPERLINK()");
  assert.equal(neutralizeSpreadsheetCell("  =CMD|'/c calc'!A0"), "'  =CMD|'/c calc'!A0");
  assert.equal(neutralizeSpreadsheetCell("  +Leading Space"), "'  +Leading Space");
  assert.equal(neutralizeSpreadsheetCell("  -Leading Minus"), "'  -Leading Minus");
  assert.equal(neutralizeSpreadsheetCell("  @Leading At"), "'  @Leading At");
  assert.equal(neutralizeSpreadsheetCell("\t=VND_TAB_FORMULA"), "'\t=VND_TAB_FORMULA");
  assert.equal(neutralizeSpreadsheetCell("\tstandalone tab"), "'\tstandalone tab");
  assert.equal(neutralizeSpreadsheetCell("\rstandalone cr"), "'\rstandalone cr");
  assert.equal(neutralizeSpreadsheetCell("  \tindented tab"), "'  \tindented tab");
  assert.equal(neutralizeSpreadsheetCell("\n=1+1"), "'\n=1+1");

  // Control characters stripped before trigger check (prevents \x00=1+1 bypass)
  assert.equal(neutralizeSpreadsheetCell("\u0000=1+1"), "'=1+1");
  assert.equal(neutralizeSpreadsheetCell("\u0007+1+1"), "'+1+1");
  assert.equal(neutralizeSpreadsheetCell("\u0000\tpayload"), "'\tpayload");
  assert.equal(neutralizeSpreadsheetCell("Nguyễn\u0000\u0007\u001f Văn A\u007f"), "Nguyễn Văn A");
  assert.equal(SPREADSHEET_FORMULA_TRIGGER_RE.test("\tfoo"), true);
  assert.equal(SPREADSHEET_FORMULA_TRIGGER_RE.test("\rfoo"), true);
});

test("STANDARD_XLSX_DOWNLOAD_HEADERS and buildStandardXlsxDownloadHeaders emit strict security headers", () => {
  assert.deepEqual(STANDARD_XLSX_DOWNLOAD_HEADERS, {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  });
  assert.equal(Object.isFrozen(STANDARD_XLSX_DOWNLOAD_HEADERS), true);

  const headers = buildStandardXlsxDownloadHeaders("report-2026-12-14.xlsx", {
    "Content-Length": "1234",
  });
  assert.deepEqual(headers, {
    "Content-Type": XLSX_CONTENT_TYPE,
    "Content-Disposition": 'attachment; filename="report-2026-12-14.xlsx"',
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Length": "1234",
  });

  // Strips header-breaking characters from filenames defensively
  const sanitizedHeaders = buildStandardXlsxDownloadHeaders('bad"\r\nX-Evil: 1.xlsx');
  assert.equal(
    sanitizedHeaders["Content-Disposition"],
    'attachment; filename="bad___X-Evil: 1.xlsx"',
  );
});

test("SEC-23: next.config.ts disables X-Powered-By and emits baseline HTTP security headers on /(.*)", async () => {
  const mod = await import("../../../next.config.ts");
  const config = mod.default;
  assert.equal(config.poweredByHeader, false);
  assert.equal(typeof config.headers, "function");

  const rules = await config.headers();
  assert.ok(Array.isArray(rules) && rules.length >= 1);
  const globalRule = rules.find((rule) => rule.source === "/(.*)");
  assert.ok(globalRule, "Expected /(.*) security header rule");

  const headerMap = new Map(globalRule.headers.map((h) => [h.key, h.value]));
  assert.equal(headerMap.get("X-Frame-Options"), "DENY");
  assert.equal(headerMap.get("X-Content-Type-Options"), "nosniff");
  assert.equal(headerMap.get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.equal(
    headerMap.get("Permissions-Policy"),
    "camera=(self), microphone=(), geolocation=(self)",
  );
  assert.equal(
    headerMap.get("Content-Security-Policy"),
    "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  );
});
