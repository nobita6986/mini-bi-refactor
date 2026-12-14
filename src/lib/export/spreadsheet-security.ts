/**
 * Shared spreadsheet export security helpers (SEC-20 / SEC-21).
 *
 * - Strips unsafe ASCII control characters (preserving `\t`, `\r`, `\n` for
 *   formula-trigger inspection and intentional multiline wrapping).
 * - Neutralizes Excel/Calc formula triggers (`/^\s*[=+\-@\t\r]/`) against both
 *   raw and cleaned/trimmed representations by prefixing `'`.
 * - Provides standard private, non-sniffed, no-referrer XLSX download headers.
 */

export const XLSX_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const SPREADSHEET_FORMULA_TRIGGER_RE = /^\s*[=+\-@\t\r]/;
const UNSAFE_CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/**
 * Strips unsafe ASCII control characters and neutralizes spreadsheet formula
 * triggers (`/^\s*[=+\-@\t\r]/`) against raw, cleaned, and trimmed values with
 * a leading apostrophe (`'`).
 */
export function neutralizeSpreadsheetCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  const raw = typeof value === "string" ? value : String(value);
  const cleaned = raw.replace(UNSAFE_CONTROL_CHARS_RE, "");
  const trimmed = cleaned.trim();
  if (
    SPREADSHEET_FORMULA_TRIGGER_RE.test(raw) ||
    SPREADSHEET_FORMULA_TRIGGER_RE.test(cleaned) ||
    SPREADSHEET_FORMULA_TRIGGER_RE.test(trimmed)
  ) {
    return `'${cleaned}`;
  }
  return cleaned;
}

export const STANDARD_XLSX_DOWNLOAD_HEADERS: Readonly<{
  "Cache-Control": "private, no-store";
  "X-Content-Type-Options": "nosniff";
  "Referrer-Policy": "no-referrer";
}> = Object.freeze({
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
});

export function buildStandardXlsxDownloadHeaders(
  filename: string,
  extraHeaders?: Readonly<Record<string, string>>,
): Record<string, string> {
  const safeFilename = filename.replace(/[\r\n"\\]/g, "_");
  return {
    "Content-Type": XLSX_CONTENT_TYPE,
    "Content-Disposition": `attachment; filename="${safeFilename}"`,
    ...STANDARD_XLSX_DOWNLOAD_HEADERS,
    ...extraHeaders,
  };
}
