import assert from "node:assert/strict";
import test from "node:test";

import { formatTimestamp } from "./format.ts";
import {
  formatVnDate,
  formatVnDateOrEmpty,
  formatVnDateTime,
  parseVnDateInputToIso,
} from "./vn-date-format.ts";

test("formatVnDate: pure YYYY-MM-DD / YYYY-M-D / D/M/YYYY parsing normalizes to zero-padded DD/MM/YYYY", () => {
  assert.equal(formatVnDate("2026-09-07"), "07/09/2026");
  assert.equal(formatVnDate("2026-07-09"), "09/07/2026");
  assert.equal(formatVnDate("2026-9-7"), "07/09/2026");
  assert.equal(formatVnDate("4/12/2026"), "04/12/2026");
  assert.equal(formatVnDate("7/9/2026"), "07/09/2026");
  assert.equal(formatVnDate("  4/12/2026  "), "04/12/2026");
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

test("formatVnDate: preserves invalid/non-date legacy strings verbatim and handles empty/null", () => {
  assert.equal(formatVnDate(null), "—");
  assert.equal(formatVnDate(undefined), "—");
  assert.equal(formatVnDate(""), "—");
  assert.equal(formatVnDate("   "), "—");
  assert.equal(formatVnDate(null, ""), "");
  assert.equal(formatVnDate("14/10/1990"), "14/10/1990");
  assert.equal(formatVnDate("31/02/2024"), "31/02/2024");
  assert.equal(formatVnDate("19901014"), "19901014");
  assert.equal(formatVnDate("2002-28-12"), "2002-28-12");
  assert.equal(formatVnDate("2026-02-30"), "2026-02-30");
  assert.equal(formatVnDate("Chưa rõ"), "Chưa rõ");
});

test("formatVnDateTime: formats ISO timestamps and unpadded VN datetimes to DD/MM/YYYY HH:mm", () => {
  // 2026-09-07T07:35:00Z -> 07/09/2026 14:35 GMT+7
  assert.equal(formatVnDateTime("2026-09-07T07:35:00.000Z"), "07/09/2026 14:35");
  // Midnight boundary in GMT+7 (must be 00:05, never 24:05)
  assert.equal(formatVnDateTime("2026-09-06T17:05:00.000Z"), "07/09/2026 00:05");
  // Postgres space-separated timestamp
  assert.equal(formatVnDateTime("2026-07-09 02:04:00+00"), "09/07/2026 09:04");
  // Unpadded and padded VN datetimes
  assert.equal(formatVnDateTime("4/12/2026 9:5"), "04/12/2026 09:05");
  assert.equal(formatVnDateTime("04/12/2026 09:05"), "04/12/2026 09:05");
  assert.equal(formatVnDateTime("31/02/2024 9:5"), "31/02/2024 9:5");
  assert.equal(formatVnDateTime("4/12/2026 24:00"), "4/12/2026 24:00");
  // Date-only returns zero-padded DD/MM/YYYY
  assert.equal(formatVnDateTime("2026-09-07"), "07/09/2026");
  assert.equal(formatVnDateTime("2026-07-09"), "09/07/2026");
  assert.equal(formatVnDateTime("4/12/2026"), "04/12/2026");
  // Fallback & legacy
  assert.equal(formatVnDateTime(null), "—");
  assert.equal(formatVnDateTime(""), "—");
  assert.equal(formatVnDateTime("14/10/1990"), "14/10/1990");
});

test("parseVnDateInputToIso: parses VN and ISO calendar dates into strict YYYY-MM-DD or null", () => {
  assert.equal(parseVnDateInputToIso("4/12/2026"), "2026-12-04");
  assert.equal(parseVnDateInputToIso("04/12/2026"), "2026-12-04");
  assert.equal(parseVnDateInputToIso("7/9/2026"), "2026-09-07");
  assert.equal(parseVnDateInputToIso("2026-9-7"), "2026-09-07");
  assert.equal(parseVnDateInputToIso("2026-09-07"), "2026-09-07");
  assert.equal(parseVnDateInputToIso("2026-07-09"), "2026-07-09");
  assert.equal(parseVnDateInputToIso("29/02/2024"), "2024-02-29");
  assert.equal(parseVnDateInputToIso("  4/12/2026  "), "2026-12-04");
  assert.equal(parseVnDateInputToIso(""), null);
  assert.equal(parseVnDateInputToIso("   "), null);
  assert.equal(parseVnDateInputToIso("31/02/2024"), null);
  assert.equal(parseVnDateInputToIso("29/02/2025"), null);
  assert.equal(parseVnDateInputToIso("2002-28-12"), null);
  assert.equal(parseVnDateInputToIso("19901014"), null);
  assert.equal(parseVnDateInputToIso("not-a-date"), null);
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
