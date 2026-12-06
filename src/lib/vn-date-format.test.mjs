import assert from "node:assert/strict";
import test from "node:test";

import { formatTimestamp } from "./format.ts";
import {
  formatVnDate,
  formatVnDateOrEmpty,
  formatVnDateTime,
} from "./vn-date-format.ts";

test("formatVnDate: pure YYYY-MM-DD parsing avoids month/day swap and TZ drift", () => {
  assert.equal(formatVnDate("2026-09-07"), "07/09/2026");
  assert.equal(formatVnDate("2026-07-09"), "09/07/2026");
  assert.equal(formatVnDate("2024-02-29"), "29/02/2024");
  assert.equal(formatVnDate("  2026-01-05  "), "05/01/2026");
});

test("formatVnDate: formats ISO timestamps in Asia/Ho_Chi_Minh (GMT+7)", () => {
  // 2026-09-06T17:05:00Z -> 2026-09-07 00:05 GMT+7
  assert.equal(formatVnDate("2026-09-06T17:05:00.000Z"), "07/09/2026");
  // 2026-09-07T16:59:59Z -> 2026-09-07 23:59 GMT+7
  assert.equal(formatVnDate("2026-09-07T16:59:59.000Z"), "07/09/2026");
  // Explicit +07:00 offset
  assert.equal(formatVnDate("2026-07-09T14:35:00+07:00"), "09/07/2026");
});

test("formatVnDate: preserves non-ISO legacy strings verbatim and handles empty/null", () => {
  assert.equal(formatVnDate(null), "—");
  assert.equal(formatVnDate(undefined), "—");
  assert.equal(formatVnDate(""), "—");
  assert.equal(formatVnDate("   "), "—");
  assert.equal(formatVnDate(null, ""), "");
  assert.equal(formatVnDate("14/10/1990"), "14/10/1990");
  assert.equal(formatVnDate("19901014"), "19901014");
  assert.equal(formatVnDate("2002-28-12"), "2002-28-12");
  assert.equal(formatVnDate("2026-02-30"), "2026-02-30");
  assert.equal(formatVnDate("Chưa rõ"), "Chưa rõ");
});

test("formatVnDateTime: formats ISO timestamps to DD/MM/YYYY HH:mm (GMT+7, 24h) and date-only to DD/MM/YYYY", () => {
  // 2026-09-07T07:35:00Z -> 07/09/2026 14:35 GMT+7
  assert.equal(formatVnDateTime("2026-09-07T07:35:00.000Z"), "07/09/2026 14:35");
  // Midnight boundary in GMT+7 (must be 00:05, never 24:05)
  assert.equal(formatVnDateTime("2026-09-06T17:05:00.000Z"), "07/09/2026 00:05");
  // Postgres space-separated timestamp
  assert.equal(formatVnDateTime("2026-07-09 02:04:00+00"), "09/07/2026 09:04");
  // Date-only returns DD/MM/YYYY
  assert.equal(formatVnDateTime("2026-09-07"), "07/09/2026");
  assert.equal(formatVnDateTime("2026-07-09"), "09/07/2026");
  // Fallback & legacy
  assert.equal(formatVnDateTime(null), "—");
  assert.equal(formatVnDateTime(""), "—");
  assert.equal(formatVnDateTime("14/10/1990"), "14/10/1990");
});

test("formatVnDateOrEmpty: returns empty string for null/empty and DD/MM/YYYY for ISO dates", () => {
  assert.equal(formatVnDateOrEmpty(null), "");
  assert.equal(formatVnDateOrEmpty(undefined), "");
  assert.equal(formatVnDateOrEmpty("   "), "");
  assert.equal(formatVnDateOrEmpty("2026-09-07"), "07/09/2026");
  assert.equal(formatVnDateOrEmpty("2026-07-09"), "09/07/2026");
  assert.equal(formatVnDateOrEmpty("14/10/1990"), "14/10/1990");
});

test("formatTimestamp: outputs DD/MM/YYYY HH:mm (GMT+7) and fails closed to — on invalid input", () => {
  assert.equal(formatTimestamp("2026-09-07T07:35:45.000Z"), "07/09/2026 14:35 (GMT+7)");
  assert.equal(formatTimestamp("2026-09-06T17:05:00.000Z"), "07/09/2026 00:05 (GMT+7)");
  assert.equal(formatTimestamp(null), "—");
  assert.equal(formatTimestamp(undefined), "—");
  assert.equal(formatTimestamp(""), "—");
  assert.equal(formatTimestamp("not-a-date"), "—");
});
