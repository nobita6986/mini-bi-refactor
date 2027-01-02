/**
 * Branch 360 Phase 4 & Phase 5 — Branch Finance P&L Contract.
 *
 * Pure TypeScript contract module (no `server-only`) so unit tests and UI modules
 * can import shared validation, error mapping, and constants directly.
 */

import {
  ASSET_UUID_PATTERN,
  COST_CATEGORY_CODES,
  hasForbiddenSecretInUnknown,
  isAssetUuid,
  isValidIsoCalendarDate,
  type CostCategoryCode,
} from "../assets/asset-contract.ts";

export { COST_CATEGORY_CODES, type CostCategoryCode };

export const BRANCH_FINANCE_PERIOD_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
export const BRANCH_FINANCE_MAX_JSON_BYTES = 64 * 1024;

export const BRANCH_FINANCE_LINE_KINDS = [
  "REVENUE_ACTUAL",
  "STAFF_PAYROLL",
  "WORKER_PAYROLL_HRP",
  "WORKER_PAYROLL_VENDOR_ADJ",
  "OPEX_RECURRING",
  "OPEX_ADHOC",
  "CAPEX_MANUAL",
] as const;
export type BranchFinanceLineKind = (typeof BRANCH_FINANCE_LINE_KINDS)[number];

export const BRANCH_PERIOD_PLAN_STATUSES = ["OPEN", "LOCKED"] as const;
export type BranchPeriodPlanStatus = (typeof BRANCH_PERIOD_PLAN_STATUSES)[number];

export const BRANCH_FINANCE_SOURCE_KINDS = ["MANUAL", "IMPORT", "AUTO_SYNC"] as const;
export type BranchFinanceSourceKind = (typeof BRANCH_FINANCE_SOURCE_KINDS)[number];

export type BranchFinanceErrorCode =
  | "UNAUTHENTICATED"
  | "ACTOR_NOT_AVAILABLE"
  | "CSRF_REJECTED"
  | "CONTENT_TYPE_INVALID"
  | "BODY_INVALID"
  | "CLIENT_AUTHORITY_FIELD_FORBIDDEN"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "IDEMPOTENCY_KEY_INVALID"
  | "IDEMPOTENCY_CONFLICT"
  | "ASSET_SECRET_FORBIDDEN"
  | "BRANCH_FINANCE_FORBIDDEN"
  | "BRANCH_FINANCE_INPUT_INVALID"
  | "BRANCH_NOT_FOUND"
  | "BRANCH_FINANCE_ENTRY_NOT_FOUND"
  | "PROJECT_PAY_PERIOD_NOT_FOUND"
  | "BRANCH_FINANCE_PROJECT_NO_BRANCH"
  | "BRANCH_FINANCE_NO_FINALIZED_PAYSLIP"
  | "VERSION_CONFLICT"
  | "BRANCH_PERIOD_LOCKED"
  | "BRANCH_ENTRY_ALREADY_VOIDED"
  | "BRANCH_FINANCE_UNAVAILABLE";

export type BranchFinanceParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: BranchFinanceErrorCode };

export function isValidPeriodMonth(value: unknown): value is string {
  return typeof value === "string" && BRANCH_FINANCE_PERIOD_PATTERN.test(value.trim());
}

export function branchFinanceHttpStatusForError(code: BranchFinanceErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "CSRF_REJECTED":
    case "BRANCH_FINANCE_FORBIDDEN":
      return 403;
    case "BRANCH_NOT_FOUND":
    case "BRANCH_FINANCE_ENTRY_NOT_FOUND":
    case "PROJECT_PAY_PERIOD_NOT_FOUND":
      return 404;
    case "IDEMPOTENCY_CONFLICT":
    case "VERSION_CONFLICT":
    case "BRANCH_PERIOD_LOCKED":
    case "BRANCH_ENTRY_ALREADY_VOIDED":
    case "BRANCH_FINANCE_PROJECT_NO_BRANCH":
    case "BRANCH_FINANCE_NO_FINALIZED_PAYSLIP":
      return 409;
    case "CONTENT_TYPE_INVALID":
      return 415;
    case "BRANCH_FINANCE_UNAVAILABLE":
      return 503;
    case "ASSET_SECRET_FORBIDDEN":
    case "BODY_INVALID":
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "IDEMPOTENCY_KEY_REQUIRED":
    case "IDEMPOTENCY_KEY_INVALID":
    case "BRANCH_FINANCE_INPUT_INVALID":
      return 400;
  }
}

export function branchFinanceErrorMessage(code: BranchFinanceErrorCode): string {
  switch (code) {
    case "UNAUTHENTICATED":
      return "Vui lòng đăng nhập để truy cập Tài chính Chi nhánh.";
    case "ACTOR_NOT_AVAILABLE":
      return "Tài khoản chưa được kích hoạt hoặc không khả dụng.";
    case "CSRF_REJECTED":
      return "Yêu cầu bị từ chối do không hợp lệ nguồn gốc (CSRF).";
    case "CONTENT_TYPE_INVALID":
      return "Định dạng dữ liệu gửi lên không được hỗ trợ.";
    case "BODY_INVALID":
      return "Nội dung yêu cầu không đúng định dạng JSON.";
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
      return "Không được gửi trường định danh thẩm quyền từ phía trình duyệt.";
    case "IDEMPOTENCY_KEY_REQUIRED":
    case "IDEMPOTENCY_KEY_INVALID":
      return "Thiếu hoặc sai định dạng UUID của khóa chống gửi trùng (Idempotency-Key).";
    case "IDEMPOTENCY_CONFLICT":
      return "Khóa Idempotency-Key đã được dùng cho một nội dung thao tác khác.";
    case "ASSET_SECRET_FORBIDDEN":
      return "Không được phép nhập mật khẩu, Private Key, API key hoặc token bảo mật vào dữ liệu tài chính.";
    case "BRANCH_FINANCE_FORBIDDEN":
      return "Bạn không có quyền truy cập hoặc chỉnh sửa dữ liệu Tài chính Chi nhánh.";
    case "BRANCH_NOT_FOUND":
      return "Không tìm thấy chi nhánh yêu cầu.";
    case "BRANCH_FINANCE_ENTRY_NOT_FOUND":
      return "Không tìm thấy bút toán tài chính chi nhánh.";
    case "PROJECT_PAY_PERIOD_NOT_FOUND":
      return "Không tìm thấy chu kỳ công–lương của dự án để đồng bộ P&L.";
    case "BRANCH_FINANCE_PROJECT_NO_BRANCH":
      return "Dự án này chưa được gán vào chi nhánh vận hành; hãy gán chi nhánh trước khi đồng bộ P&L.";
    case "BRANCH_FINANCE_NO_FINALIZED_PAYSLIP":
      return "Dự án chưa có bảng lương cuối kỳ ở trạng thái Đã phát hành hoặc Đã chi lương để đồng bộ P&L.";
    case "VERSION_CONFLICT":
      return "Kế hoạch kỳ tài chính vừa thay đổi ở phiên khác. Vui lòng tải lại trước khi lưu.";
    case "BRANCH_PERIOD_LOCKED":
      return "Kỳ tài chính của chi nhánh đã được khóa sổ (LOCKED). Mở khóa kế hoạch kỳ trước khi điều chỉnh.";
    case "BRANCH_ENTRY_ALREADY_VOIDED":
      return "Bút toán tài chính này đã được hủy trước đó.";
    case "BRANCH_FINANCE_INPUT_INVALID":
      return "Thông tin tài chính gửi lên không hợp lệ. Vui lòng kiểm tra kỳ YYYY-MM và số tiền.";
    case "BRANCH_FINANCE_UNAVAILABLE":
      return "Dịch vụ Tài chính Chi nhánh tạm thời không khả dụng. Vui lòng thử lại.";
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  return Object.keys(obj).every((k) => allowed.has(k));
}

export function resolveBranchFinanceIdempotencyKey(
  headerValue: string | null,
  bodyValue?: unknown,
): { ok: true; key: string } | { ok: false; code: BranchFinanceErrorCode } {
  const h = headerValue?.trim() ?? "";
  const b = typeof bodyValue === "string" ? bodyValue.trim() : "";
  if (bodyValue !== undefined && bodyValue !== null && typeof bodyValue !== "string") {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }
  if (h && !ASSET_UUID_PATTERN.test(h)) {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }
  if (b && !ASSET_UUID_PATTERN.test(b)) {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }
  if (h && b && h.toLowerCase() !== b.toLowerCase()) {
    return { ok: false, code: "IDEMPOTENCY_KEY_INVALID" };
  }
  const chosen = (h || b).toLowerCase();
  if (!chosen) {
    return { ok: false, code: "IDEMPOTENCY_KEY_REQUIRED" };
  }
  return { ok: true, key: chosen };
}

export function parsePeriodMonthQuery(
  searchParams: URLSearchParams,
): BranchFinanceParseResult<string | null> {
  const raw = searchParams.get("period_month")?.trim() ?? "";
  if (!raw) return { ok: true, value: null };
  if (!isValidPeriodMonth(raw)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }
  return { ok: true, value: raw };
}

const SAVE_PLAN_KEYS = new Set([
  "branch_id",
  "period_month",
  "revenue_expected_vnd",
  "opex_budget_vnd",
  "status",
  "notes",
  "expected_version",
  "idempotency_key",
]);

export function parseSavePeriodPlanBody(
  body: unknown,
): BranchFinanceParseResult<Record<string, unknown>> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, SAVE_PLAN_KEYS)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }
  if (!isAssetUuid(body.branch_id) || !isValidPeriodMonth(body.period_month)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }

  const rev = body.revenue_expected_vnd ?? 0;
  const opex = body.opex_budget_vnd ?? 0;
  if (
    typeof rev !== "number" ||
    !Number.isSafeInteger(rev) ||
    rev < 0 ||
    typeof opex !== "number" ||
    !Number.isSafeInteger(opex) ||
    opex < 0
  ) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }

  const status =
    typeof body.status === "string" ? body.status.trim().toUpperCase() : "OPEN";
  if (!(BRANCH_PERIOD_PLAN_STATUSES as readonly string[]).includes(status)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }

  const notes = typeof body.notes === "string" ? body.notes.trim() : "";
  if (notes.length > 2000) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }

  if (
    body.expected_version !== undefined &&
    body.expected_version !== null &&
    (typeof body.expected_version !== "number" ||
      !Number.isInteger(body.expected_version) ||
      body.expected_version < 0)
  ) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }

  const clean: Record<string, unknown> = {
    branch_id: body.branch_id.trim().toLowerCase(),
    period_month: body.period_month.trim(),
    revenue_expected_vnd: rev,
    opex_budget_vnd: opex,
    status,
    notes,
  };
  if (typeof body.expected_version === "number" && body.expected_version > 0) {
    clean.expected_version = body.expected_version;
  }
  return { ok: true, value: clean };
}

const CREATE_ENTRY_KEYS = new Set([
  "branch_id",
  "period_month",
  "project_id",
  "line_kind",
  "cost_category_code",
  "amount_vnd",
  "description",
  "occurred_on",
  "attachment_id",
  "source_kind",
  "source_ref",
  "idempotency_key",
]);

export function parseCreateFinanceEntryBody(
  body: unknown,
): BranchFinanceParseResult<Record<string, unknown>> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, CREATE_ENTRY_KEYS)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }
  if (!isAssetUuid(body.branch_id) || !isValidPeriodMonth(body.period_month)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }

  const lineKind =
    typeof body.line_kind === "string" ? body.line_kind.trim().toUpperCase() : "";
  if (!(BRANCH_FINANCE_LINE_KINDS as readonly string[]).includes(lineKind)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }

  const cat =
    typeof body.cost_category_code === "string"
      ? body.cost_category_code.trim().toUpperCase()
      : "OTHER";
  if (!(COST_CATEGORY_CODES as readonly string[]).includes(cat)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }

  const amt = body.amount_vnd;
  if (
    typeof amt !== "number" ||
    !Number.isSafeInteger(amt) ||
    (lineKind !== "WORKER_PAYROLL_VENDOR_ADJ" && amt <= 0) ||
    (lineKind === "WORKER_PAYROLL_VENDOR_ADJ" && amt === 0)
  ) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }

  const desc = typeof body.description === "string" ? body.description.trim() : "";
  if (desc.length < 1 || desc.length > 1000) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }

  let occurredOn: string | null = null;
  if (body.occurred_on !== undefined && body.occurred_on !== null && body.occurred_on !== "") {
    if (
      typeof body.occurred_on !== "string" ||
      !isValidIsoCalendarDate(body.occurred_on.trim())
    ) {
      return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
    }
    occurredOn = body.occurred_on.trim();
  }

  let projectId: string | null = null;
  if (body.project_id !== undefined && body.project_id !== null && body.project_id !== "") {
    if (typeof body.project_id !== "string" || body.project_id.trim().length > 128) {
      return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
    }
    projectId = body.project_id.trim();
  }

  let attachmentId: string | null = null;
  if (
    body.attachment_id !== undefined &&
    body.attachment_id !== null &&
    body.attachment_id !== ""
  ) {
    if (!isAssetUuid(body.attachment_id)) {
      return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
    }
    attachmentId = body.attachment_id.trim().toLowerCase();
  }

  const clean: Record<string, unknown> = {
    branch_id: body.branch_id.trim().toLowerCase(),
    period_month: body.period_month.trim(),
    line_kind: lineKind,
    cost_category_code: cat,
    amount_vnd: amt,
    description: desc,
  };
  if (occurredOn) clean.occurred_on = occurredOn;
  if (projectId) clean.project_id = projectId;
  if (attachmentId) clean.attachment_id = attachmentId;

  return { ok: true, value: clean };
}

const VOID_ENTRY_KEYS = new Set(["void_reason", "idempotency_key"]);

export function parseVoidFinanceEntryBody(
  body: unknown,
  entryId: string,
): BranchFinanceParseResult<Record<string, unknown>> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, VOID_ENTRY_KEYS)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }
  if (!isAssetUuid(entryId)) {
    return { ok: false, code: "BRANCH_FINANCE_ENTRY_NOT_FOUND" };
  }
  const reason = typeof body.void_reason === "string" ? body.void_reason.trim() : "";
  if (reason.length < 2 || reason.length > 1000) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }
  return {
    ok: true,
    value: {
      entry_id: entryId.trim().toLowerCase(),
      void_reason: reason,
    },
  };
}

const COPY_RECURRING_KEYS = new Set([
  "branch_id",
  "period_month",
  "include_lease_rent",
  "idempotency_key",
]);

export function parseCopyRecurringBody(
  body: unknown,
): BranchFinanceParseResult<Record<string, unknown>> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, COPY_RECURRING_KEYS)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }
  if (!isAssetUuid(body.branch_id) || !isValidPeriodMonth(body.period_month)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }
  if (
    body.include_lease_rent !== undefined &&
    typeof body.include_lease_rent !== "boolean"
  ) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }
  return {
    ok: true,
    value: {
      branch_id: body.branch_id.trim().toLowerCase(),
      period_month: body.period_month.trim(),
      include_lease_rent: body.include_lease_rent !== false,
    },
  };
}

const SYNC_PAYROLL_PERIOD_KEYS = new Set(["project_pay_period_id", "note"]);

export function parseSyncPayrollPeriodBody(
  body: unknown,
): BranchFinanceParseResult<{ project_pay_period_id: string; note: string | null }> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, SYNC_PAYROLL_PERIOD_KEYS)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }
  if (!isAssetUuid(body.project_pay_period_id)) {
    return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
  }
  let note: string | null = null;
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== "string") {
      return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
    }
    const trimmed = body.note.trim();
    if (trimmed.length > 500) {
      return { ok: false, code: "BRANCH_FINANCE_INPUT_INVALID" };
    }
    note = trimmed || null;
  }
  return {
    ok: true,
    value: {
      project_pay_period_id: body.project_pay_period_id.trim().toLowerCase(),
      note,
    },
  };
}
