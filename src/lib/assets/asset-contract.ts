/**
 * Branch 360 Phase 3 & Phase 5 — Assets, Warehouses, CCDC Custody & Stocktake Contract.
 *
 * Pure TypeScript contract module (no `server-only`) so unit tests and UI modules
 * can import shared constants, secret-blocker helpers, and request parsers directly.
 */

export const ASSET_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const ASSET_CODE_PATTERN = /^(TS|BQ)-\d{4}-\d{4,8}$/i;
export const ASSET_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/;
export const ASSET_ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export const ASSET_MAX_JSON_BYTES = 64 * 1024;
export const ASSET_NOTIFICATIONS_CHANGED_EVENT = "bi:asset-notifications-changed";

export const COST_CATEGORY_CODES = [
  "KITCHEN_APPLIANCE",
  "FURNITURE",
  "COOLING_ELECTRICAL",
  "IT_HARDWARE",
  "OFFICE_EQUIPMENT",
  "TELECOM_SIM",
  "UNIFORM_PPE",
  "SOFTWARE_LICENSE",
  "DOMAIN_HOSTING",
  "DIGITAL_CERT",
  "RENT_FACILITY",
  "UTILITIES",
  "STATIONERY",
  "REPAIR_MAINTENANCE",
  "WELFARE_EVENT",
  "PROJECT_WORKER_SUPPORT",
  "OTHER",
] as const;
export type CostCategoryCode = (typeof COST_CATEGORY_CODES)[number];

export const PROCUREMENT_ITEM_KINDS = [
  "PHYSICAL_ASSET",
  "INTANGIBLE_ASSET",
  "CONSUMABLE_OR_SERVICE",
] as const;
export type ProcurementItemKind = (typeof PROCUREMENT_ITEM_KINDS)[number];

export const ASSET_CLASSES = ["PHYSICAL", "INTANGIBLE"] as const;
export type AssetClass = (typeof ASSET_CLASSES)[number];

export const ASSET_TRACKING_MODES = ["SERIALIZED", "BULK"] as const;
export type AssetTrackingMode = (typeof ASSET_TRACKING_MODES)[number];

export const ASSET_STATUSES = [
  "IN_STOCK",
  "IN_USE",
  "MAINTENANCE",
  "DISPOSED",
  "LOST",
  "EXPIRED",
] as const;
export type AssetStatus = (typeof ASSET_STATUSES)[number];

export const ASSET_RETURN_CONDITIONS = [
  "GOOD",
  "DAMAGED",
  "LOST",
  "CONSUMED",
] as const;
export type AssetReturnCondition = (typeof ASSET_RETURN_CONDITIONS)[number];

export const ASSET_BILLING_CYCLES = [
  "ONE_TIME",
  "MONTHLY",
  "QUARTERLY",
  "YEARLY",
  "MULTI_YEAR",
] as const;
export type AssetBillingCycle = (typeof ASSET_BILLING_CYCLES)[number];

export const ASSET_SIM_KINDS = ["PHYSICAL_SIM", "ESIM"] as const;
export type AssetSimKind = (typeof ASSET_SIM_KINDS)[number];

export const ASSET_LIFECYCLE_ACTIONS = [
  "TRANSFER_BRANCH",
  "RENEW_INTANGIBLE",
  "CHANGE_STATUS",
] as const;
export type AssetLifecycleAction = (typeof ASSET_LIFECYCLE_ACTIONS)[number];

export const ASSET_ATTACHMENT_CATEGORIES = [
  "ASSET_PHOTO",
  "WARRANTY_CARD",
  "HANDOVER_DOC",
  "INVOICE",
  "STOCKTAKE_PHOTO",
  "GENERAL",
] as const;
export type AssetAttachmentCategory = (typeof ASSET_ATTACHMENT_CATEGORIES)[number];

export const ASSET_STOCKTAKE_FILTERS = [
  "ALL",
  "NEVER",
  "OVERDUE_30D",
  "PENDING_30D",
  "VERIFIED_30D",
  "VERIFIED_THIS_MONTH",
] as const;
export type AssetStocktakeFilter = (typeof ASSET_STOCKTAKE_FILTERS)[number];

export const ASSET_HOLDING_ACK_STATES = [
  "ALL",
  "PENDING",
  "ACKNOWLEDGED",
] as const;
export type AssetHoldingAckState = (typeof ASSET_HOLDING_ACK_STATES)[number];

export const ASSET_NOTIFICATION_TYPES = [
  "ASSET_HANDOVER_PENDING",
  "ASSET_HANDOVER_ACKNOWLEDGED",
  "ASSET_RETURNED",
] as const;
export type AssetNotificationType = (typeof ASSET_NOTIFICATION_TYPES)[number];

export type AssetNotificationItem = {
  notification_id: string;
  asset_id: string;
  holding_id: string | null;
  notification_type: AssetNotificationType;
  title: string;
  body: string;
  deep_link_path: string;
  is_read: boolean;
  read_at: string | null;
  created_at: string;
};

export type AssetNotificationsResult = {
  unread_count: number;
  items: AssetNotificationItem[];
};

export const FORBIDDEN_ASSET_SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
];

export function containsForbiddenAssetSecret(text: string | null | undefined): boolean {
  if (typeof text !== "string" || text.length === 0) return false;
  return FORBIDDEN_ASSET_SECRET_PATTERNS.some((re) => re.test(text));
}

export function hasForbiddenSecretInUnknown(value: unknown, depth = 0): boolean {
  if (depth > 12 || value === null || value === undefined) return false;
  if (typeof value === "string") return containsForbiddenAssetSecret(value);
  if (Array.isArray(value)) {
    return value.some((item) => hasForbiddenSecretInUnknown(item, depth + 1));
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (containsForbiddenAssetSecret(k) || hasForbiddenSecretInUnknown(v, depth + 1)) {
        return true;
      }
    }
  }
  return false;
}

export type AssetErrorCode =
  | "UNAUTHENTICATED"
  | "ACTOR_NOT_AVAILABLE"
  | "CSRF_REJECTED"
  | "CONTENT_TYPE_INVALID"
  | "BODY_INVALID"
  | "CLIENT_AUTHORITY_FIELD_FORBIDDEN"
  | "IDEMPOTENCY_KEY_REQUIRED"
  | "IDEMPOTENCY_KEY_INVALID"
  | "IDEMPOTENCY_CONFLICT"
  | "ASSET_FORBIDDEN"
  | "ASSET_SECRET_FORBIDDEN"
  | "ASSET_INPUT_INVALID"
  | "ASSET_WAREHOUSE_INVALID"
  | "ASSET_NOT_FOUND"
  | "ASSET_HOLDING_NOT_FOUND"
  | "ASSET_ATTACHMENT_NOT_FOUND"
  | "PERSON_NOT_FOUND"
  | "APPROVAL_REQUEST_NOT_FOUND"
  | "VERSION_CONFLICT"
  | "ASSET_ALREADY_INTAKEN"
  | "ASSET_NOT_AVAILABLE"
  | "ASSET_INSUFFICIENT_QUANTITY"
  | "ASSET_QUANTITY_BELOW_ASSIGNED"
  | "ASSET_HOLDING_ALREADY_RETURNED"
  | "PERSON_INACTIVE"
  | "APPROVAL_NOT_DISBURSED"
  | "ASSET_ATTACHMENT_INVALID"
  | "ASSET_ATTACHMENT_TOO_LARGE"
  | "ASSET_STORAGE_UNAVAILABLE"
  | "ASSET_UNAVAILABLE";

export type AssetParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: AssetErrorCode };

export function isAssetUuid(value: unknown): value is string {
  return typeof value === "string" && ASSET_UUID_PATTERN.test(value.trim());
}

export function isValidAssetRef(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  return ASSET_UUID_PATTERN.test(trimmed) || ASSET_REF_PATTERN.test(trimmed);
}

export function isValidIsoCalendarDate(value: string): boolean {
  if (!ASSET_ISO_DATE_PATTERN.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function assetHttpStatusForError(code: AssetErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "CSRF_REJECTED":
    case "ASSET_FORBIDDEN":
      return 403;
    case "ASSET_NOT_FOUND":
    case "ASSET_HOLDING_NOT_FOUND":
    case "ASSET_ATTACHMENT_NOT_FOUND":
    case "PERSON_NOT_FOUND":
    case "APPROVAL_REQUEST_NOT_FOUND":
      return 404;
    case "IDEMPOTENCY_CONFLICT":
    case "VERSION_CONFLICT":
    case "ASSET_ALREADY_INTAKEN":
    case "ASSET_NOT_AVAILABLE":
    case "ASSET_INSUFFICIENT_QUANTITY":
    case "ASSET_QUANTITY_BELOW_ASSIGNED":
    case "ASSET_HOLDING_ALREADY_RETURNED":
    case "PERSON_INACTIVE":
    case "APPROVAL_NOT_DISBURSED":
      return 409;
    case "CONTENT_TYPE_INVALID":
      return 415;
    case "ASSET_ATTACHMENT_TOO_LARGE":
      return 413;
    case "ASSET_STORAGE_UNAVAILABLE":
    case "ASSET_UNAVAILABLE":
      return 503;
    case "ASSET_SECRET_FORBIDDEN":
    case "BODY_INVALID":
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "IDEMPOTENCY_KEY_REQUIRED":
    case "IDEMPOTENCY_KEY_INVALID":
    case "ASSET_INPUT_INVALID":
    case "ASSET_WAREHOUSE_INVALID":
    case "ASSET_ATTACHMENT_INVALID":
      return 400;
  }
}

export function assetErrorMessage(code: AssetErrorCode): string {
  switch (code) {
    case "UNAUTHENTICATED":
      return "Vui lòng đăng nhập để truy cập Kho & Tài sản.";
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
    case "ASSET_FORBIDDEN":
      return "Bạn không có quyền thực hiện thao tác này trên Kho & Tài sản.";
    case "ASSET_SECRET_FORBIDDEN":
      return "Không được phép lưu mật khẩu, Private Key, API key hoặc token bảo mật vào hồ sơ tài sản.";
    case "ASSET_WAREHOUSE_INVALID":
      return "Kho lưu trữ không thuộc chi nhánh đã chọn hoặc đã ngừng hoạt động.";
    case "ASSET_NOT_FOUND":
      return "Không tìm thấy hồ sơ tài sản hoặc CCDC.";
    case "ASSET_HOLDING_NOT_FOUND":
      return "Không tìm thấy bản ghi bàn giao tài sản cá nhân.";
    case "ASSET_ATTACHMENT_NOT_FOUND":
      return "Không tìm thấy tệp đính kèm tài sản.";
    case "PERSON_NOT_FOUND":
      return "Không tìm thấy hồ sơ nhân sự.";
    case "APPROVAL_REQUEST_NOT_FOUND":
      return "Không tìm thấy phiếu đề xuất mua sắm nguồn.";
    case "VERSION_CONFLICT":
      return "Dữ liệu tài sản vừa thay đổi ở phiên khác. Vui lòng tải lại trước khi lưu.";
    case "ASSET_ALREADY_INTAKEN":
      return "Dòng hàng hóa của phiếu đề xuất này đã được nhập kho trước đó.";
    case "ASSET_NOT_AVAILABLE":
      return "Tài sản hiện không ở trạng thái sẵn sàng để cấp phát.";
    case "ASSET_INSUFFICIENT_QUANTITY":
      return "Số lượng tồn kho khả dụng không đủ để cấp phát.";
    case "ASSET_QUANTITY_BELOW_ASSIGNED":
      return "Tổng số lượng lô không được nhỏ hơn số lượng đang cấp phát cho nhân sự.";
    case "ASSET_HOLDING_ALREADY_RETURNED":
      return "Bản ghi bàn giao này đã được thu hồi về kho trước đó.";
    case "PERSON_INACTIVE":
      return "Không thể bàn giao tài sản cho nhân sự đã ngừng làm việc.";
    case "APPROVAL_NOT_DISBURSED":
      return "Phiếu đề xuất mua sắm chưa giải ngân hoặc chưa hoàn tất nên chưa thể nhập kho.";
    case "ASSET_ATTACHMENT_INVALID":
      return "Tệp đính kèm không hợp lệ (chỉ hỗ trợ ảnh JPG/PNG/WebP hoặc PDF).";
    case "ASSET_ATTACHMENT_TOO_LARGE":
      return "Kích thước tệp vượt quá giới hạn 15 MB.";
    case "ASSET_STORAGE_UNAVAILABLE":
      return "Kho lưu trữ chứng từ tạm thời không khả dụng.";
    case "ASSET_INPUT_INVALID":
      return "Dữ liệu tài sản không hợp lệ. Vui lòng kiểm tra lại các trường bắt buộc.";
    case "ASSET_UNAVAILABLE":
      return "Dịch vụ Kho & Tài sản tạm thời không khả dụng. Vui lòng thử lại.";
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

function parseOptionalUuid(raw: unknown): AssetParseResult<string | null> {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (!isAssetUuid(raw)) return { ok: false, code: "ASSET_INPUT_INVALID" };
  return { ok: true, value: raw.trim().toLowerCase() };
}

function parseOptionalDate(raw: unknown): AssetParseResult<string | null> {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, code: "ASSET_INPUT_INVALID" };
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!isValidIsoCalendarDate(trimmed)) return { ok: false, code: "ASSET_INPUT_INVALID" };
  return { ok: true, value: trimmed };
}

function parseOptionalSafeNonNegInt(
  raw: unknown,
  max = 1_000_000_000_000,
): AssetParseResult<number | null> {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  const num =
    typeof raw === "number"
      ? raw
      : typeof raw === "string" && /^\d+$/.test(raw.trim())
        ? Number(raw.trim())
        : NaN;
  if (!Number.isSafeInteger(num) || num < 0 || num > max) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  return { ok: true, value: num };
}

export function resolveAssetIdempotencyKey(
  headerValue: string | null,
  bodyValue?: unknown,
): { ok: true; key: string } | { ok: false; code: AssetErrorCode } {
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

// ---------------------------------------------------------------------------
// Query & Body Parsers
// ---------------------------------------------------------------------------

export type ParsedAssetListFilter = {
  scope?: "MY_HOLDINGS" | "COMPANY";
  branch_id?: string;
  warehouse_id?: string;
  asset_class?: AssetClass;
  status?: AssetStatus;
  cost_category_code?: CostCategoryCode;
  stocktake_filter?: AssetStocktakeFilter;
  q?: string;
  limit: number;
  offset: number;
};

export function parseAssetListQuery(
  searchParams: URLSearchParams,
): AssetParseResult<ParsedAssetListFilter> {
  const out: ParsedAssetListFilter = { limit: 50, offset: 0 };

  const rawScope = searchParams.get("scope")?.trim().toUpperCase() ?? "";
  if (rawScope && rawScope !== "ALL") {
    if (rawScope !== "MY_HOLDINGS" && rawScope !== "COMPANY") {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.scope = rawScope;
  }

  const rawBranch = searchParams.get("branch_id")?.trim() ?? "";
  if (rawBranch && rawBranch.toUpperCase() !== "ALL") {
    if (!isAssetUuid(rawBranch)) return { ok: false, code: "ASSET_INPUT_INVALID" };
    out.branch_id = rawBranch.toLowerCase();
  }

  const rawWh = searchParams.get("warehouse_id")?.trim() ?? "";
  if (rawWh && rawWh.toUpperCase() !== "ALL") {
    if (!isAssetUuid(rawWh)) return { ok: false, code: "ASSET_INPUT_INVALID" };
    out.warehouse_id = rawWh.toLowerCase();
  }

  const rawClass = searchParams.get("asset_class")?.trim().toUpperCase() ?? "";
  if (rawClass && rawClass !== "ALL") {
    if (!(ASSET_CLASSES as readonly string[]).includes(rawClass)) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.asset_class = rawClass as AssetClass;
  }

  const rawStatus = searchParams.get("status")?.trim().toUpperCase() ?? "";
  if (rawStatus && rawStatus !== "ALL") {
    if (!(ASSET_STATUSES as readonly string[]).includes(rawStatus)) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.status = rawStatus as AssetStatus;
  }

  const rawCat = searchParams.get("cost_category_code")?.trim().toUpperCase() ?? "";
  if (rawCat && rawCat !== "ALL") {
    if (!(COST_CATEGORY_CODES as readonly string[]).includes(rawCat)) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.cost_category_code = rawCat as CostCategoryCode;
  }

  const rawStocktake = searchParams.get("stocktake_filter")?.trim().toUpperCase() ?? "";
  if (rawStocktake && rawStocktake !== "ALL") {
    if (!(ASSET_STOCKTAKE_FILTERS as readonly string[]).includes(rawStocktake)) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.stocktake_filter = rawStocktake as AssetStocktakeFilter;
  }

  const rawQ = searchParams.get("q")?.trim() ?? "";
  if (rawQ) {
    if (rawQ.length > 160) return { ok: false, code: "ASSET_INPUT_INVALID" };
    out.q = rawQ;
  }

  const rawLimit = searchParams.get("limit")?.trim() ?? "";
  if (rawLimit) {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.limit = n;
  }

  const rawOffset = searchParams.get("offset")?.trim() ?? "";
  if (rawOffset) {
    const n = Number(rawOffset);
    if (!Number.isInteger(n) || n < 0 || n > 100_000) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.offset = n;
  }

  return { ok: true, value: out };
}

const UPSERT_ASSET_KEYS = new Set([
  "asset_id",
  "branch_id",
  "warehouse_id",
  "asset_class",
  "tracking_mode",
  "cost_category_code",
  "display_name",
  "description",
  "total_quantity",
  "purchase_cost_vnd",
  "purchase_date",
  "vendor_name",
  "serial_or_imei",
  "brand_model",
  "warranty_expires_on",
  "sim_phone_number",
  "sim_carrier",
  "sim_kind",
  "account_identifier",
  "credential_vault_ref",
  "billing_cycle",
  "renewal_cost_vnd",
  "expires_on",
  "auto_renew",
  "expected_version",
  "idempotency_key",
]);

export function parseUpsertAssetBody(
  body: unknown,
  options: { isUpdate: boolean; assetRef?: string },
): AssetParseResult<Record<string, unknown>> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, UPSERT_ASSET_KEYS)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }

  const branchRes = parseOptionalUuid(body.branch_id);
  if (!branchRes.ok) return branchRes;
  if (!options.isUpdate && !branchRes.value) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }

  const whRes = parseOptionalUuid(body.warehouse_id);
  if (!whRes.ok) return whRes;

  const rawClass =
    typeof body.asset_class === "string"
      ? body.asset_class.trim().toUpperCase()
      : options.isUpdate
        ? undefined
        : "PHYSICAL";
  if (rawClass !== undefined && !(ASSET_CLASSES as readonly string[]).includes(rawClass)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }

  const rawMode =
    typeof body.tracking_mode === "string"
      ? body.tracking_mode.trim().toUpperCase()
      : options.isUpdate
        ? undefined
        : "SERIALIZED";
  if (rawMode !== undefined && !(ASSET_TRACKING_MODES as readonly string[]).includes(rawMode)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }

  const rawCat =
    typeof body.cost_category_code === "string"
      ? body.cost_category_code.trim().toUpperCase()
      : options.isUpdate
        ? undefined
        : "OTHER";
  if (rawCat !== undefined && !(COST_CATEGORY_CODES as readonly string[]).includes(rawCat)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }

  if (typeof body.display_name !== "string") {
    if (!options.isUpdate) return { ok: false, code: "ASSET_INPUT_INVALID" };
  } else {
    const trimmedName = body.display_name.trim();
    if (trimmedName.length < 1 || trimmedName.length > 240) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
  }

  const qtyRes = parseOptionalSafeNonNegInt(body.total_quantity, 1_000_000);
  if (!qtyRes.ok) return qtyRes;
  if (qtyRes.value !== null && qtyRes.value < 1) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }

  const costRes = parseOptionalSafeNonNegInt(body.purchase_cost_vnd);
  if (!costRes.ok) return costRes;
  const renewRes = parseOptionalSafeNonNegInt(body.renewal_cost_vnd);
  if (!renewRes.ok) return renewRes;

  const purchaseDateRes = parseOptionalDate(body.purchase_date);
  if (!purchaseDateRes.ok) return purchaseDateRes;
  const warrantyDateRes = parseOptionalDate(body.warranty_expires_on);
  if (!warrantyDateRes.ok) return warrantyDateRes;
  const expiresDateRes = parseOptionalDate(body.expires_on);
  if (!expiresDateRes.ok) return expiresDateRes;

  if (body.sim_kind !== undefined && body.sim_kind !== null && body.sim_kind !== "") {
    if (
      typeof body.sim_kind !== "string" ||
      !(ASSET_SIM_KINDS as readonly string[]).includes(body.sim_kind.trim().toUpperCase())
    ) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
  }

  if (body.billing_cycle !== undefined && body.billing_cycle !== null && body.billing_cycle !== "") {
    if (
      typeof body.billing_cycle !== "string" ||
      !(ASSET_BILLING_CYCLES as readonly string[]).includes(body.billing_cycle.trim().toUpperCase())
    ) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
  }

  if (options.isUpdate) {
    if (
      typeof body.expected_version !== "number" ||
      !Number.isInteger(body.expected_version) ||
      body.expected_version < 1
    ) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
  }

  const cleanPayload: Record<string, unknown> = { ...body };
  delete cleanPayload.idempotency_key;
  if (options.isUpdate && options.assetRef) {
    cleanPayload.asset_id = options.assetRef.trim();
  }

  return { ok: true, value: cleanPayload };
}

const INTAKE_KEYS = new Set([
  "request_id",
  "line_index",
  "warehouse_id",
  "tracking_mode",
  "quantity",
  "display_name",
  "description",
  "cost_category_code",
  "purchase_cost_vnd",
  "purchase_date",
  "vendor_name",
  "serial_or_imei",
  "brand_model",
  "warranty_expires_on",
  "sim_phone_number",
  "sim_carrier",
  "sim_kind",
  "account_identifier",
  "credential_vault_ref",
  "billing_cycle",
  "renewal_cost_vnd",
  "expires_on",
  "auto_renew",
  "assign_to_person_id",
  "assigned_quantity",
  "seat_or_sub_identifier",
  "handover_note",
  "idempotency_key",
]);

export function parseIntakeFromApprovalBody(
  body: unknown,
): AssetParseResult<Record<string, unknown>> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, INTAKE_KEYS)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }
  if (!isAssetUuid(body.request_id)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (
    typeof body.line_index !== "number" ||
    !Number.isInteger(body.line_index) ||
    body.line_index < 0
  ) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  const whRes = parseOptionalUuid(body.warehouse_id);
  if (!whRes.ok) return whRes;
  const assignPersonRes = parseOptionalUuid(body.assign_to_person_id);
  if (!assignPersonRes.ok) return assignPersonRes;

  const warrantyRes = parseOptionalDate(body.warranty_expires_on);
  if (!warrantyRes.ok) return warrantyRes;
  const expiresRes = parseOptionalDate(body.expires_on);
  if (!expiresRes.ok) return expiresRes;

  const cleanPayload: Record<string, unknown> = { ...body };
  delete cleanPayload.idempotency_key;
  return { ok: true, value: cleanPayload };
}

const ASSIGN_KEYS = new Set([
  "holder_person_id",
  "assigned_quantity",
  "seat_or_sub_identifier",
  "handover_note",
  "attachment_id",
  "expected_version",
  "idempotency_key",
]);

export function parseAssignAssetBody(
  body: unknown,
  assetRef: string,
): AssetParseResult<Record<string, unknown>> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, ASSIGN_KEYS)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }
  if (!isAssetUuid(body.holder_person_id)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  const qty = body.assigned_quantity === undefined ? 1 : body.assigned_quantity;
  if (typeof qty !== "number" || !Number.isInteger(qty) || qty < 1 || qty > 1_000_000) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  const attRes = parseOptionalUuid(body.attachment_id);
  if (!attRes.ok) return attRes;
  if (
    body.expected_version !== undefined &&
    body.expected_version !== null &&
    (typeof body.expected_version !== "number" ||
      !Number.isInteger(body.expected_version) ||
      body.expected_version < 1)
  ) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }

  const cleanPayload: Record<string, unknown> = {
    ...body,
    asset_id: assetRef.trim(),
    assigned_quantity: qty,
  };
  if (cleanPayload.expected_version === null) {
    delete cleanPayload.expected_version;
  }
  delete cleanPayload.idempotency_key;
  return { ok: true, value: cleanPayload };
}

const ACKNOWLEDGE_KEYS = new Set(["holding_id", "expected_version", "idempotency_key"]);

export function parseAcknowledgeHoldingBody(
  body: unknown,
): AssetParseResult<{ holding_id: string; expected_version: number }> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, ACKNOWLEDGE_KEYS)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (!isAssetUuid(body.holding_id)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (
    typeof body.expected_version !== "number" ||
    !Number.isInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  return {
    ok: true,
    value: {
      holding_id: body.holding_id.trim().toLowerCase(),
      expected_version: body.expected_version,
    },
  };
}

const RETURN_KEYS = new Set([
  "holding_id",
  "expected_version",
  "return_condition",
  "returned_to_warehouse_id",
  "return_note",
  "idempotency_key",
]);

export function parseReturnHoldingBody(
  body: unknown,
  assetRef: string,
): AssetParseResult<Record<string, unknown>> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, RETURN_KEYS)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }
  if (!isAssetUuid(body.holding_id)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (
    typeof body.expected_version !== "number" ||
    !Number.isInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  const cond =
    typeof body.return_condition === "string"
      ? body.return_condition.trim().toUpperCase()
      : "GOOD";
  if (!(ASSET_RETURN_CONDITIONS as readonly string[]).includes(cond)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  const whRes = parseOptionalUuid(body.returned_to_warehouse_id);
  if (!whRes.ok) return whRes;

  const cleanPayload: Record<string, unknown> = {
    ...body,
    asset_id: assetRef.trim(),
    return_condition: cond,
  };
  delete cleanPayload.idempotency_key;
  return { ok: true, value: cleanPayload };
}

const LIFECYCLE_KEYS = new Set([
  "action",
  "expected_version",
  "to_branch_id",
  "to_warehouse_id",
  "expires_on",
  "renewal_cost_vnd",
  "billing_cycle",
  "auto_renew",
  "status",
  "note",
  "reason",
  "idempotency_key",
]);

export function parseLifecycleAssetBody(
  body: unknown,
  assetRef: string,
): AssetParseResult<Record<string, unknown>> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, LIFECYCLE_KEYS)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }
  const action = typeof body.action === "string" ? body.action.trim().toUpperCase() : "";
  if (!(ASSET_LIFECYCLE_ACTIONS as readonly string[]).includes(action)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (
    typeof body.expected_version !== "number" ||
    !Number.isInteger(body.expected_version) ||
    body.expected_version < 1
  ) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }

  if (action === "TRANSFER_BRANCH") {
    if (!isAssetUuid(body.to_branch_id)) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    const whRes = parseOptionalUuid(body.to_warehouse_id);
    if (!whRes.ok) return whRes;
  } else if (action === "RENEW_INTANGIBLE") {
    const expRes = parseOptionalDate(body.expires_on);
    if (!expRes.ok || !expRes.value) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    const costRes = parseOptionalSafeNonNegInt(body.renewal_cost_vnd);
    if (!costRes.ok) return costRes;
  } else if (action === "CHANGE_STATUS") {
    const nextStatus = typeof body.status === "string" ? body.status.trim().toUpperCase() : "";
    if (!(ASSET_STATUSES as readonly string[]).includes(nextStatus)) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
  }

  const cleanPayload: Record<string, unknown> = {
    ...body,
    asset_id: assetRef.trim(),
    action,
  };
  delete cleanPayload.idempotency_key;
  return { ok: true, value: cleanPayload };
}

const STOCKTAKE_KEYS = new Set(["note", "idempotency_key"]);

export function parseStocktakeAssetBody(
  body: unknown,
): AssetParseResult<{ note: string }> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, STOCKTAKE_KEYS)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }
  if (body.note !== undefined && body.note !== null && typeof body.note !== "string") {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (note.length > 500) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  return { ok: true, value: { note } };
}

export function parseAssetAttachmentCategory(
  raw: string | null | undefined,
): AssetParseResult<AssetAttachmentCategory> {
  const normalized = (raw ?? "").trim().toUpperCase() || "GENERAL";
  if (!(ASSET_ATTACHMENT_CATEGORIES as readonly string[]).includes(normalized)) {
    return { ok: false, code: "ASSET_ATTACHMENT_INVALID" };
  }
  return { ok: true, value: normalized as AssetAttachmentCategory };
}

export function parseAssetAttachmentTitle(
  raw: string | null | undefined,
): AssetParseResult<string> {
  const trimmed = (raw ?? "").trim();
  if (containsForbiddenAssetSecret(trimmed)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }
  if (trimmed.length > 256) {
    return { ok: false, code: "ASSET_ATTACHMENT_INVALID" };
  }
  return { ok: true, value: trimmed };
}

export type ParsedActiveHoldingsFilter = {
  branch_id?: string;
  warehouse_id?: string;
  holder_person_id?: string;
  asset_id?: string;
  asset_class?: AssetClass;
  cost_category_code?: CostCategoryCode;
  ack_state?: AssetHoldingAckState;
  q?: string;
  limit: number;
  offset: number;
};

export function parseActiveHoldingsQuery(
  searchParams: URLSearchParams,
): AssetParseResult<ParsedActiveHoldingsFilter> {
  const out: ParsedActiveHoldingsFilter = { limit: 50, offset: 0 };

  const rawBranch = searchParams.get("branch_id")?.trim() ?? "";
  if (rawBranch && rawBranch.toUpperCase() !== "ALL") {
    if (!isAssetUuid(rawBranch)) return { ok: false, code: "ASSET_INPUT_INVALID" };
    out.branch_id = rawBranch.toLowerCase();
  }

  const rawWh = searchParams.get("warehouse_id")?.trim() ?? "";
  if (rawWh && rawWh.toUpperCase() !== "ALL") {
    if (!isAssetUuid(rawWh)) return { ok: false, code: "ASSET_INPUT_INVALID" };
    out.warehouse_id = rawWh.toLowerCase();
  }

  const rawHolder = searchParams.get("holder_person_id")?.trim() ?? "";
  if (rawHolder && rawHolder.toUpperCase() !== "ALL") {
    if (!isAssetUuid(rawHolder)) return { ok: false, code: "ASSET_INPUT_INVALID" };
    out.holder_person_id = rawHolder.toLowerCase();
  }

  const rawAssetId = searchParams.get("asset_id")?.trim() ?? "";
  if (rawAssetId && rawAssetId.toUpperCase() !== "ALL") {
    if (!isAssetUuid(rawAssetId)) return { ok: false, code: "ASSET_INPUT_INVALID" };
    out.asset_id = rawAssetId.toLowerCase();
  }

  const rawClass = searchParams.get("asset_class")?.trim().toUpperCase() ?? "";
  if (rawClass && rawClass !== "ALL") {
    if (!(ASSET_CLASSES as readonly string[]).includes(rawClass)) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.asset_class = rawClass as AssetClass;
  }

  const rawCat = searchParams.get("cost_category_code")?.trim().toUpperCase() ?? "";
  if (rawCat && rawCat !== "ALL") {
    if (!(COST_CATEGORY_CODES as readonly string[]).includes(rawCat)) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.cost_category_code = rawCat as CostCategoryCode;
  }

  const rawAck = searchParams.get("ack_state")?.trim().toUpperCase() ?? "";
  if (rawAck && rawAck !== "ALL") {
    if (!(ASSET_HOLDING_ACK_STATES as readonly string[]).includes(rawAck)) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.ack_state = rawAck as AssetHoldingAckState;
  }

  const rawQ = searchParams.get("q")?.trim() ?? "";
  if (rawQ) {
    if (rawQ.length > 160) return { ok: false, code: "ASSET_INPUT_INVALID" };
    out.q = rawQ;
  }

  const rawLimit = searchParams.get("limit")?.trim() ?? "";
  if (rawLimit) {
    const n = Number(rawLimit);
    if (!Number.isInteger(n) || n < 1 || n > 100) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.limit = n;
  }

  const rawOffset = searchParams.get("offset")?.trim() ?? "";
  if (rawOffset) {
    const n = Number(rawOffset);
    if (!Number.isInteger(n) || n < 0 || n > 100_000) {
      return { ok: false, code: "ASSET_INPUT_INVALID" };
    }
    out.offset = n;
  }

  return { ok: true, value: out };
}

const BULK_STOCKTAKE_KEYS = new Set(["asset_ids", "note", "idempotency_key"]);

export function parseBulkStocktakeBody(
  body: unknown,
): AssetParseResult<{ asset_ids: string[]; note: string }> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, BULK_STOCKTAKE_KEYS)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (hasForbiddenSecretInUnknown(body)) {
    return { ok: false, code: "ASSET_SECRET_FORBIDDEN" };
  }
  if (!Array.isArray(body.asset_ids) || body.asset_ids.length < 1 || body.asset_ids.length > 100) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const rawId of body.asset_ids) {
    if (!isAssetUuid(rawId)) return { ok: false, code: "ASSET_INPUT_INVALID" };
    const norm = rawId.trim().toLowerCase();
    if (!seen.has(norm)) {
      seen.add(norm);
      uniqueIds.push(norm);
    }
  }
  if (uniqueIds.length < 1 || uniqueIds.length > 100) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  if (body.note !== undefined && body.note !== null && typeof body.note !== "string") {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (note.length > 500) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  return { ok: true, value: { asset_ids: uniqueIds, note } };
}

const ASSET_NOTIF_MARK_READ_KEYS = new Set(["notification_id", "mark_all"]);

export function parseAssetNotificationMarkReadBody(
  body: unknown,
): AssetParseResult<{ notification_id: string | null; mark_all: boolean }> {
  if (!isPlainObject(body) || !hasOnlyAllowedKeys(body, ASSET_NOTIF_MARK_READ_KEYS)) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  const markAll = body.mark_all === true;
  if (body.mark_all !== undefined && typeof body.mark_all !== "boolean") {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  const notifRes = parseOptionalUuid(body.notification_id);
  if (!notifRes.ok) return notifRes;
  if (!markAll && !notifRes.value) {
    return { ok: false, code: "ASSET_INPUT_INVALID" };
  }
  return {
    ok: true,
    value: {
      notification_id: notifRes.value,
      mark_all: markAll,
    },
  };
}

export function projectAssetNotificationsResult(
  raw: unknown,
): AssetNotificationsResult | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.unread_count !== "number" ||
    !Number.isSafeInteger(raw.unread_count) ||
    raw.unread_count < 0 ||
    !Array.isArray(raw.items)
  ) {
    return null;
  }
  const items: AssetNotificationItem[] = [];
  for (const entry of raw.items) {
    if (!isPlainObject(entry)) return null;
    if (
      typeof entry.notification_id !== "string" ||
      typeof entry.asset_id !== "string" ||
      (entry.holding_id !== null && typeof entry.holding_id !== "string") ||
      typeof entry.notification_type !== "string" ||
      !(ASSET_NOTIFICATION_TYPES as readonly string[]).includes(entry.notification_type) ||
      typeof entry.title !== "string" ||
      typeof entry.body !== "string" ||
      typeof entry.deep_link_path !== "string" ||
      typeof entry.is_read !== "boolean" ||
      (entry.read_at !== null && typeof entry.read_at !== "string") ||
      typeof entry.created_at !== "string"
    ) {
      return null;
    }
    items.push({
      notification_id: entry.notification_id,
      asset_id: entry.asset_id,
      holding_id: entry.holding_id,
      notification_type: entry.notification_type as AssetNotificationType,
      title: entry.title,
      body: entry.body,
      deep_link_path: entry.deep_link_path,
      is_read: entry.is_read || entry.read_at !== null,
      read_at: entry.read_at,
      created_at: entry.created_at,
    });
  }
  return {
    unread_count: raw.unread_count,
    items,
  };
}
