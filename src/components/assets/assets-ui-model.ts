import type { BadgeTone } from "@/components/ui/badge";
import { hcmTodayIso } from "@/components/ui/vn-date-field";
import {
  resolveBrandingIdentity,
  type OrgBrandingIdentity,
} from "@/lib/appearance/contract";

export const ASSET_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const ASSET_ID_OR_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,127}$/;

export const ASSET_COST_CATEGORY_CODES = [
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

export type AssetCostCategoryCode = (typeof ASSET_COST_CATEGORY_CODES)[number];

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

export const ASSET_ATTACHMENT_CATEGORIES = [
  "ASSET_PHOTO",
  "WARRANTY_CARD",
  "HANDOVER_DOC",
  "INVOICE",
  "STOCKTAKE_PHOTO",
  "GENERAL",
] as const;
export type AssetAttachmentCategory = (typeof ASSET_ATTACHMENT_CATEGORIES)[number];

export type AssetWorkspaceTabId =
  | "my-holdings"
  | "physical"
  | "intangible"
  | "assigned"
  | "stocktake"
  | "pending-intakes";

export type AssetWorkspaceTabDefinition = {
  readonly id: AssetWorkspaceTabId;
  readonly label: string;
};

export const ASSET_WORKSPACE_TABS: readonly AssetWorkspaceTabDefinition[] = [
  { id: "my-holdings", label: "CCDC & Tài sản của tôi" },
  { id: "physical", label: "Tài sản vật lý & SIM" },
  { id: "intangible", label: "Tài sản số & Bản quyền" },
  { id: "assigned", label: "Tài sản đã cấp" },
  { id: "stocktake", label: "Kiểm kê nhanh" },
  { id: "pending-intakes", label: "Chờ nhập kho từ Đề xuất" },
];

export type AssetStocktakeFilter =
  | "ALL"
  | "NEVER"
  | "OVERDUE_30D"
  | "PENDING_30D"
  | "VERIFIED_30D"
  | "VERIFIED_THIS_MONTH";

export type AssetHoldingAckState = "ALL" | "PENDING" | "ACKNOWLEDGED";

export function extractAssetCodeFromQrText(rawText: string | null | undefined): string {
  const trimmed = (rawText ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsedUrl = new URL(trimmed);
    const match = /\/assets\/([^/?#]+)/i.exec(parsedUrl.pathname);
    if (match?.[1]) {
      return decodeURIComponent(match[1]).trim();
    }
  } catch {
    // Not a full URL; inspect raw path/code
  }
  const pathMatch = /\/assets\/([^/?#\s]+)/i.exec(trimmed);
  if (pathMatch?.[1]) {
    return decodeURIComponent(pathMatch[1]).trim();
  }
  const codeMatch = /\b((?:TS|BQ)-\d{4}-\d{3,8})\b/i.exec(trimmed);
  if (codeMatch?.[1]) {
    return codeMatch[1].toUpperCase();
  }
  return trimmed.slice(0, 128);
}

export function resolveAssetWorkspaceTab(
  rawTab: string | null | undefined,
): AssetWorkspaceTabId {
  const normalized = typeof rawTab === "string" ? rawTab.trim().toLowerCase() : "";
  const found = ASSET_WORKSPACE_TABS.find((t) => t.id === normalized);
  return found ? found.id : "my-holdings";
}

// ---------------------------------------------------------------------------
// Secret-Pattern Blocker (Client + Contract Defense-in-Depth)
// ---------------------------------------------------------------------------

export const SECRET_FORBIDDEN_WARNING_MESSAGE =
  "Không nhập mật khẩu / API key / token vào hệ thống. Chỉ lưu định danh tài khoản (email/domain/SĐT) và tên mục tham chiếu trong trình quản lý mật khẩu (Vault).";

const SECRET_BLOCKER_PATTERNS: ReadonlyArray<{
  readonly kind: "PRIVATE_KEY" | "GITHUB_TOKEN" | "SK_KEY" | "JWT_TOKEN";
  readonly pattern: RegExp;
}> = [
  { kind: "PRIVATE_KEY", pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i },
  { kind: "GITHUB_TOKEN", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { kind: "SK_KEY", pattern: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  {
    kind: "JWT_TOKEN",
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  },
];

export function detectForbiddenSecretPattern(
  text: string | null | undefined,
): {
  blocked: boolean;
  kind: "PRIVATE_KEY" | "GITHUB_TOKEN" | "SK_KEY" | "JWT_TOKEN" | null;
  message: string | null;
} {
  if (typeof text !== "string" || text.trim() === "") {
    return { blocked: false, kind: null, message: null };
  }
  for (const entry of SECRET_BLOCKER_PATTERNS) {
    if (entry.pattern.test(text)) {
      return {
        blocked: true,
        kind: entry.kind,
        message: SECRET_FORBIDDEN_WARNING_MESSAGE,
      };
    }
  }
  return { blocked: false, kind: null, message: null };
}

export function findSecretViolationInRecord(
  fields: Readonly<Record<string, string | null | undefined>>,
): {
  blocked: boolean;
  field: string | null;
  kind: "PRIVATE_KEY" | "GITHUB_TOKEN" | "SK_KEY" | "JWT_TOKEN" | null;
  message: string | null;
} {
  for (const [field, value] of Object.entries(fields)) {
    const check = detectForbiddenSecretPattern(value);
    if (check.blocked) {
      return {
        blocked: true,
        field,
        kind: check.kind,
        message: check.message,
      };
    }
  }
  return { blocked: false, field: null, kind: null, message: null };
}

// ---------------------------------------------------------------------------
// Labels & Badge Metadata
// ---------------------------------------------------------------------------

export function costCategoryLabel(code: string | null | undefined): string {
  switch (code) {
    case "KITCHEN_APPLIANCE":
      return "Thiết bị bếp & ăn uống";
    case "FURNITURE":
      return "Bàn ghế & nội thất";
    case "COOLING_ELECTRICAL":
      return "Điều hòa, quạt & điện gia dụng";
    case "IT_HARDWARE":
      return "Máy tính & thiết bị CNTT";
    case "OFFICE_EQUIPMENT":
      return "Thiết bị văn phòng (TV/máy in/chấm công)";
    case "TELECOM_SIM":
      return "Điện thoại & SIM công vụ";
    case "UNIFORM_PPE":
      return "Đồng phục & bảo hộ lao động";
    case "SOFTWARE_LICENSE":
      return "Bản quyền phần mềm & SaaS";
    case "DOMAIN_HOSTING":
      return "Tên miền, Hosting & Cloud";
    case "DIGITAL_CERT":
      return "Chữ ký số, SSL & chứng thư số";
    case "RENT_FACILITY":
      return "Thuê mặt bằng & hạ tầng";
    case "UTILITIES":
      return "Điện, nước, Internet & viễn thông";
    case "STATIONERY":
      return "Văn phòng phẩm & tiêu hao";
    case "REPAIR_MAINTENANCE":
      return "Sửa chữa & bảo trì";
    case "WELFARE_EVENT":
      return "Phúc lợi, sinh nhật, sự kiện & tiếp khách";
    case "PROJECT_WORKER_SUPPORT":
      return "Vật tư hỗ trợ NLĐ & tuyển dụng dự án";
    case "OTHER":
      return "Danh mục khác";
    default:
      return code || "Chưa phân loại";
  }
}

export function assetClassBadgeMeta(assetClass: string | null | undefined): {
  label: string;
  tone: BadgeTone;
} {
  return assetClass === "INTANGIBLE"
    ? { label: "Tài sản số & Bản quyền", tone: "primary" }
    : { label: "Tài sản vật lý & CCDC", tone: "info" };
}

export function assetTrackingModeBadgeMeta(mode: string | null | undefined): {
  label: string;
  tone: BadgeTone;
} {
  return mode === "BULK"
    ? { label: "Theo lô (BULK)", tone: "warning" }
    : { label: "Đơn chiếc / Serial", tone: "neutral" };
}

export function assetStatusBadgeMeta(status: string | null | undefined): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case "IN_STOCK":
      return { label: "Trong kho sẵn sàng", tone: "success" };
    case "IN_USE":
      return { label: "Đang cấp phát / sử dụng", tone: "primary" };
    case "MAINTENANCE":
      return { label: "Đang bảo trì / sửa chữa", tone: "warning" };
    case "DISPOSED":
      return { label: "Đã thanh lý / hủy", tone: "neutral" };
    case "LOST":
      return { label: "Báo mất / thất lạc", tone: "danger" };
    case "EXPIRED":
      return { label: "Đã hết hạn", tone: "danger" };
    default:
      return { label: status || "Không xác định", tone: "neutral" };
  }
}

export function returnConditionBadgeMeta(condition: string | null | undefined): {
  label: string;
  tone: BadgeTone;
} {
  switch (condition) {
    case "GOOD":
      return { label: "Tốt · Tái sử dụng", tone: "success" };
    case "DAMAGED":
      return { label: "Hư hỏng / Cần sửa", tone: "warning" };
    case "LOST":
      return { label: "Thất lạc / Mất", tone: "danger" };
    case "CONSUMED":
      return { label: "Đã tiêu hao hết", tone: "neutral" };
    default:
      return { label: condition || "—", tone: "neutral" };
  }
}

export function billingCycleLabel(cycle: string | null | undefined): string {
  switch (cycle) {
    case "ONE_TIME":
      return "Mua đứt 1 lần";
    case "MONTHLY":
      return "Hàng tháng";
    case "QUARTERLY":
      return "Hàng quý";
    case "YEARLY":
      return "Hàng năm";
    case "MULTI_YEAR":
      return "Nhiều năm";
    default:
      return cycle || "—";
  }
}

export function simKindLabel(kind: string | null | undefined): string {
  if (kind === "ESIM") return "eSIM";
  if (kind === "PHYSICAL_SIM") return "SIM vật lý";
  return kind || "SIM công vụ";
}

export function assetAttachmentCategoryLabel(cat: string | null | undefined): string {
  switch (cat) {
    case "ASSET_PHOTO":
      return "Ảnh thực tế tài sản";
    case "WARRANTY_CARD":
      return "Phiếu bảo hành / Tem serial";
    case "HANDOVER_DOC":
      return "Biên bản bàn giao / Thu hồi";
    case "INVOICE":
      return "Hóa đơn / Chứng từ mua sắm";
    case "STOCKTAKE_PHOTO":
      return "Ảnh kiểm kê thực tế";
    case "GENERAL":
    default:
      return "Tài liệu chung";
  }
}

export function assetEventKindBadgeMeta(eventKind: string | null | undefined): {
  label: string;
  tone: BadgeTone;
} {
  const upper = (eventKind ?? "").toUpperCase();
  if (upper.includes("INTAKE") || upper.includes("CREATED")) {
    return { label: "Nhập kho / Khởi tạo", tone: "success" };
  }
  if (upper.includes("ASSIGN")) {
    return { label: "Bàn giao cá nhân", tone: "primary" };
  }
  if (upper.includes("ACKNOWLEDGE")) {
    return { label: "Nhân sự xác nhận nhận", tone: "success" };
  }
  if (upper.includes("RETURN")) {
    return { label: "Thu hồi về kho", tone: "info" };
  }
  if (upper.includes("STOCKTAKE")) {
    return { label: "Xác nhận kiểm kê QR", tone: "success" };
  }
  if (upper.includes("TRANSFER")) {
    return { label: "Điều chuyển chi nhánh", tone: "warning" };
  }
  if (upper.includes("RENEW")) {
    return { label: "Gia hạn bản quyền", tone: "primary" };
  }
  if (upper.includes("DISPOS") || upper.includes("LOST")) {
    return { label: "Thanh lý / Báo mất", tone: "danger" };
  }
  if (upper.includes("OFFBOARD")) {
    return { label: "Ghi nhận ngoại lệ nghỉ việc", tone: "danger" };
  }
  return { label: "Cập nhật hồ sơ", tone: "neutral" };
}

// ---------------------------------------------------------------------------
// Formatting & Date Expiry Warnings
// ---------------------------------------------------------------------------

export function formatAssetVnd(amount: number | string | null | undefined): string {
  const num =
    typeof amount === "number"
      ? amount
      : typeof amount === "string" && amount.trim() !== ""
        ? Number(amount)
        : NaN;
  if (!Number.isFinite(num)) return "—";
  const rounded = Math.round(num);
  const negative = rounded < 0;
  const grouped = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}${grouped} ₫`;
}

export function formatAssetByteSize(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parseIsoDateToUtcDay(iso: string | null | undefined): number | null {
  if (typeof iso !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : null;
}

export function evaluateAssetExpiryWarning(
  isoDate: string | null | undefined,
  todayIso: string = hcmTodayIso(),
): {
  isWarning: boolean;
  isExpired: boolean;
  daysRemaining: number | null;
  label: string | null;
  tone: BadgeTone;
} {
  const endDay = parseIsoDateToUtcDay(isoDate);
  const todayDay = parseIsoDateToUtcDay(todayIso);
  if (endDay === null || todayDay === null) {
    return {
      isWarning: false,
      isExpired: false,
      daysRemaining: null,
      label: null,
      tone: "neutral",
    };
  }
  const diff = endDay - todayDay;
  if (diff < 0) {
    return {
      isWarning: true,
      isExpired: true,
      daysRemaining: diff,
      label: `Quá hạn ${Math.abs(diff)} ngày`,
      tone: "danger",
    };
  }
  if (diff <= 30) {
    return {
      isWarning: true,
      isExpired: false,
      daysRemaining: diff,
      label: diff === 0 ? "Hết hạn hôm nay" : `Còn ${diff} ngày`,
      tone: diff <= 7 ? "danger" : "warning",
    };
  }
  return {
    isWarning: false,
    isExpired: false,
    daysRemaining: diff,
    label: null,
    tone: "neutral",
  };
}

export function formatBranchOptionLabel(
  displayName: string,
  branchCode?: string | null,
): string {
  const name = displayName.trim();
  const code = branchCode?.trim() ?? "";
  if (!code) return name;
  if (name.toUpperCase().includes(`(${code.toUpperCase()})`)) return name;
  return `${name} (${code})`;
}

export function createAssetIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "00000000-0000-4000-8000-000000000002";
}

// ---------------------------------------------------------------------------
// DTO Types & Resilient API Envelope Projectors
// ---------------------------------------------------------------------------

export type AssetBranchOption = {
  branch_id: string;
  branch_code: string;
  display_name: string;
  branch_kind?: string;
};

export type AssetWarehouseOption = {
  warehouse_id: string;
  branch_id?: string | null;
  warehouse_code: string;
  display_name: string;
  warehouse_kind: string;
  active: boolean;
};

export type AssetPersonOption = {
  person_id: string;
  display_name: string;
  employee_code: string | null;
  phone: string | null;
};

export type AssetSummaryHolder = {
  holding_id: string;
  holder_person_id: string;
  holder_display_name: string;
  holder_employee_code: string | null;
  holder_phone: string | null;
  holder_job_title: string | null;
  assigned_quantity: number;
  seat_or_sub_identifier: string | null;
  assigned_at: string | null;
  acknowledged_at: string | null;
  handover_note: string | null;
  version: number;
};

export type AssetListItem = {
  asset_id: string;
  asset_code: string;
  branch_id: string;
  branch_code: string | null;
  branch_name: string | null;
  warehouse_id: string;
  warehouse_code: string | null;
  warehouse_name: string | null;
  asset_class: AssetClass;
  tracking_mode: AssetTrackingMode;
  cost_category_code: AssetCostCategoryCode;
  display_name: string;
  description: string;
  status: AssetStatus;
  total_quantity: number;
  available_quantity: number;
  purchase_cost_vnd: number | null;
  purchase_date: string | null;
  vendor_name: string | null;
  serial_or_imei: string | null;
  brand_model: string | null;
  warranty_expires_on: string | null;
  sim_phone_number: string | null;
  sim_carrier: string | null;
  sim_kind: string | null;
  account_identifier: string | null;
  credential_vault_ref: string | null;
  billing_cycle: string | null;
  renewal_cost_vnd: number | null;
  expires_on: string | null;
  auto_renew: boolean;
  source_approval_request_id: string | null;
  source_approval_request_code: string | null;
  source_approval_line_index: number | null;
  active_holder_summary: string | null;
  active_holders_count: number;
  active_holders?: AssetSummaryHolder[];
  last_stocktake_at: string | null;
  last_stocktake_by_display_name: string | null;
  version: number;
  updated_at: string | null;
};

export type AssetHoldingItem = {
  holding_id: string;
  asset_id: string;
  asset_code: string;
  display_name: string;
  asset_class: AssetClass;
  tracking_mode: AssetTrackingMode;
  cost_category_code: AssetCostCategoryCode;
  branch_id: string | null;
  branch_code: string | null;
  branch_name: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  holder_person_id: string;
  holder_display_name: string | null;
  holder_employee_code: string | null;
  holder_phone: string | null;
  assigned_quantity: number;
  seat_or_sub_identifier: string | null;
  serial_or_imei: string | null;
  sim_phone_number: string | null;
  sim_carrier: string | null;
  account_identifier: string | null;
  unit_estimated_value_vnd: number | null;
  assigned_at: string;
  assigned_by_display_name: string | null;
  acknowledged_at: string | null;
  returned_at: string | null;
  returned_by_display_name: string | null;
  return_condition: AssetReturnCondition | null;
  returned_to_warehouse_id: string | null;
  returned_to_warehouse_name: string | null;
  handover_note: string | null;
  return_note: string | null;
  version: number;
};

export type AssetPersonHoldingsResult = {
  person_id: string | null;
  active_holdings: AssetHoldingItem[];
  historical_holdings: AssetHoldingItem[];
  summary: {
    active_count: number;
    unacknowledged_count: number;
    total_estimated_value_vnd: number;
  };
};

export type PendingAssetIntakeItem = {
  request_id: string;
  request_code: string;
  request_title: string | null;
  line_index: number;
  item_name: string;
  item_kind: "PHYSICAL_ASSET" | "INTANGIBLE_ASSET" | string;
  cost_category_code: AssetCostCategoryCode;
  quantity: number;
  unit_price_vnd: number | null;
  branch_id: string | null;
  branch_code: string | null;
  branch_name: string | null;
  warehouse_id: string | null;
  warehouse_code: string | null;
  warehouse_name: string | null;
  intended_recipient_person_id: string | null;
  intended_recipient_name: string | null;
  submitted_at: string | null;
};

export type AssetAttachmentItem = {
  attachment_id: string;
  category: string;
  title: string;
  file_name: string;
  mime_type: string;
  byte_size: number;
  uploaded_by_display_name: string | null;
  created_at: string;
};

export type AssetTimelineEventItem = {
  event_id: string;
  event_kind: string;
  summary: string;
  actor_display_name: string | null;
  occurred_at: string;
};

export type AssetViewerPermissions = {
  can_view_company_assets: boolean;
  can_manage_assets: boolean;
  can_assign_assets: boolean;
  can_intake_assets: boolean;
  can_create_manual_asset: boolean;
  is_admin_or_bod: boolean;
  can_verify_stocktake: boolean;
  managed_branch_ids: string[];
  self_person_id: string | null;
};

export type AssetListResponseData = {
  viewer: AssetViewerPermissions;
  kpis: {
    total_assets: number;
    in_stock_count: number;
    in_use_count: number;
    intangible_count: number;
    pending_intakes_count: number;
    active_holdings_count?: number;
    stocktake_verified_30d_count?: number;
    stocktake_pending_30d_count?: number;
    stocktake_verified_this_month_count?: number;
  };
  items: AssetListItem[];
  total: number;
  limit: number;
  offset: number;
  branches: AssetBranchOption[];
  warehouses: AssetWarehouseOption[];
  person_options: AssetPersonOption[];
};

export type AssetActiveHoldingsListItem = AssetHoldingItem & {
  holder_job_title: string | null;
  holder_status: string | null;
  brand_model: string | null;
  asset_status: AssetStatus;
  purchase_cost_vnd: number | null;
  estimated_value_vnd: number | null;
  total_quantity: number;
  available_quantity: number;
};

export type AssetActiveHoldingsResponseData = {
  viewer: AssetViewerPermissions;
  summary: {
    active_holdings_count: number;
    unacknowledged_count: number;
    acknowledged_count: number;
    distinct_holders_count: number;
    total_estimated_value_vnd: number;
  };
  items: AssetActiveHoldingsListItem[];
  total: number;
  limit: number;
  offset: number;
  branches: AssetBranchOption[];
  warehouses: AssetWarehouseOption[];
  person_options: AssetPersonOption[];
};

export type AssetDetailResponseData = {
  viewer: AssetViewerPermissions;
  asset: AssetListItem;
  active_holdings: AssetHoldingItem[];
  historical_holdings: AssetHoldingItem[];
  attachments: AssetAttachmentItem[];
  events: AssetTimelineEventItem[];
  branches: AssetBranchOption[];
  warehouses: AssetWarehouseOption[];
  person_options: AssetPersonOption[];
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asStr(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

function asNum(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function asInt(value: unknown, fallback = 0): number {
  const num = asNum(value);
  return num !== null ? Math.trunc(num) : fallback;
}

export function unwrapAssetApiPayload(payload: unknown): Record<string, unknown> | null {
  const rec = asRecord(payload);
  if (!rec) return null;
  if (rec.ok === false) return null;
  const nestedData = asRecord(rec.data);
  if (nestedData) return nestedData;
  return rec;
}

export function normalizeAssetViewerPermissions(
  raw: unknown,
  fallbackCanManage = false,
): AssetViewerPermissions {
  const rec = asRecord(raw);
  if (!rec) {
    return {
      can_view_company_assets: false,
      can_manage_assets: false,
      can_assign_assets: false,
      can_intake_assets: false,
      can_create_manual_asset: false,
      is_admin_or_bod: false,
      can_verify_stocktake: false,
      managed_branch_ids: [],
      self_person_id: null,
    };
  }
  const tier = asStr(rec.tier)?.toUpperCase() ?? "";
  const isAdminOrBod =
    typeof rec.is_admin_or_bod === "boolean"
      ? rec.is_admin_or_bod
      : tier === "EXECUTIVE" || tier === "ADMIN";
  const isExecOrManager =
    isAdminOrBod ||
    tier === "HR_OPERATOR" ||
    tier === "BRANCH_MANAGER" ||
    tier === "CUSTODIAN";
  const canManage =
    typeof rec.can_manage_assets === "boolean"
      ? rec.can_manage_assets
      : typeof rec.can_manage === "boolean"
        ? rec.can_manage
        : typeof rec.can_create_asset === "boolean"
          ? rec.can_create_asset
          : isExecOrManager || fallbackCanManage;
  const canAssign =
    typeof rec.can_assign_assets === "boolean"
      ? rec.can_assign_assets
      : typeof rec.can_assign === "boolean"
        ? rec.can_assign
        : canManage;
  const canIntake =
    typeof rec.can_intake_assets === "boolean"
      ? rec.can_intake_assets
      : typeof rec.can_intake === "boolean"
        ? rec.can_intake
        : canManage;
  const canCreateManual =
    typeof rec.can_create_manual_asset === "boolean"
      ? rec.can_create_manual_asset
      : isAdminOrBod;
  const canViewCompany =
    typeof rec.can_view_company_assets === "boolean"
      ? rec.can_view_company_assets
      : typeof rec.can_view_company === "boolean"
        ? rec.can_view_company
        : isExecOrManager || tier === "FINANCE" || canManage;
  const canStocktake =
    typeof rec.can_verify_stocktake === "boolean"
      ? rec.can_verify_stocktake
      : typeof rec.can_stocktake === "boolean"
        ? rec.can_stocktake
        : canManage || tier === "FINANCE";
  const managedBranchIds = Array.isArray(rec.managed_branch_ids)
    ? rec.managed_branch_ids.filter((id): id is string => typeof id === "string")
    : [];

  return {
    can_view_company_assets: canViewCompany,
    can_manage_assets: canManage,
    can_assign_assets: canAssign,
    can_intake_assets: canIntake,
    can_create_manual_asset: canCreateManual,
    is_admin_or_bod: isAdminOrBod,
    can_verify_stocktake: canStocktake,
    managed_branch_ids: managedBranchIds,
    self_person_id: asStr(rec.self_person_id) ?? asStr(rec.person_id),
  };
}

export function normalizeAssetListItem(raw: unknown): AssetListItem | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const assetId = asStr(rec.asset_id) ?? asStr(rec.id);
  const assetCode = asStr(rec.asset_code) ?? assetId;
  const displayName = asStr(rec.display_name) ?? asStr(rec.item_name);
  if (!assetId || !assetCode || !displayName) return null;

  const rawClass = (asStr(rec.asset_class) ?? "PHYSICAL").toUpperCase();
  const assetClass: AssetClass = rawClass === "INTANGIBLE" ? "INTANGIBLE" : "PHYSICAL";
  const rawMode = (asStr(rec.tracking_mode) ?? "SERIALIZED").toUpperCase();
  const trackingMode: AssetTrackingMode = rawMode === "BULK" ? "BULK" : "SERIALIZED";
  const rawCat = (asStr(rec.cost_category_code) ?? "OTHER").toUpperCase();
  const costCategoryCode: AssetCostCategoryCode = (
    ASSET_COST_CATEGORY_CODES as readonly string[]
  ).includes(rawCat)
    ? (rawCat as AssetCostCategoryCode)
    : "OTHER";
  const rawStatus = (asStr(rec.status) ?? "IN_STOCK").toUpperCase();
  const status: AssetStatus = (ASSET_STATUSES as readonly string[]).includes(rawStatus)
    ? (rawStatus as AssetStatus)
    : "IN_STOCK";

  const totalQty = Math.max(1, asInt(rec.total_quantity, 1));
  const availQty = Math.max(0, Math.min(totalQty, asInt(rec.available_quantity, totalQty)));

  const rawHolders = Array.isArray(rec.active_holders) ? rec.active_holders : [];
  const activeHolders: AssetSummaryHolder[] = [];
  for (const h of rawHolders) {
    const hRec = asRecord(h);
    if (!hRec) continue;
    const hId = asStr(hRec.holding_id);
    const pId = asStr(hRec.holder_person_id);
    if (!hId || !pId) continue;
    activeHolders.push({
      holding_id: hId,
      holder_person_id: pId,
      holder_display_name: asStr(hRec.holder_name) ?? asStr(hRec.holder_display_name) ?? "Nhân sự",
      holder_employee_code: asStr(hRec.holder_employee_code),
      holder_phone: asStr(hRec.holder_phone),
      holder_job_title: asStr(hRec.holder_job_title),
      assigned_quantity: Math.max(1, asInt(hRec.assigned_quantity, 1)),
      seat_or_sub_identifier: asStr(hRec.seat_or_sub_identifier),
      assigned_at: asStr(hRec.assigned_at),
      acknowledged_at: asStr(hRec.acknowledged_at),
      handover_note: asStr(hRec.handover_note),
      version: Math.max(1, asInt(hRec.version, 1)),
    });
  }

  const holderSummary =
    asStr(rec.active_holder_summary) ??
    asStr(rec.current_holder_name) ??
    asStr(rec.holder_display_name) ??
    (activeHolders.length === 1
      ? `${activeHolders[0].holder_display_name}${
          activeHolders[0].holder_employee_code
            ? ` (${activeHolders[0].holder_employee_code})`
            : ""
        }`
      : activeHolders.length > 1
        ? `${activeHolders[0].holder_display_name} +${activeHolders.length - 1} người khác`
        : null);

  return {
    asset_id: assetId,
    asset_code: assetCode,
    branch_id: asStr(rec.branch_id) ?? "",
    branch_code: asStr(rec.branch_code),
    branch_name: asStr(rec.branch_name) ?? asStr(rec.branch_display_name),
    warehouse_id: asStr(rec.warehouse_id) ?? "",
    warehouse_code: asStr(rec.warehouse_code),
    warehouse_name: asStr(rec.warehouse_name) ?? asStr(rec.warehouse_display_name),
    asset_class: assetClass,
    tracking_mode: trackingMode,
    cost_category_code: costCategoryCode,
    display_name: displayName,
    description: typeof rec.description === "string" ? rec.description : "",
    status,
    total_quantity: totalQty,
    available_quantity: availQty,
    purchase_cost_vnd: asNum(rec.purchase_cost_vnd),
    purchase_date: asStr(rec.purchase_date),
    vendor_name: asStr(rec.vendor_name),
    serial_or_imei: asStr(rec.serial_or_imei),
    brand_model: asStr(rec.brand_model),
    warranty_expires_on: asStr(rec.warranty_expires_on),
    sim_phone_number: asStr(rec.sim_phone_number),
    sim_carrier: asStr(rec.sim_carrier),
    sim_kind: asStr(rec.sim_kind),
    account_identifier: asStr(rec.account_identifier),
    credential_vault_ref: asStr(rec.credential_vault_ref),
    billing_cycle: asStr(rec.billing_cycle),
    renewal_cost_vnd: asNum(rec.renewal_cost_vnd),
    expires_on: asStr(rec.expires_on),
    auto_renew: rec.auto_renew === true,
    source_approval_request_id: asStr(rec.source_approval_request_id),
    source_approval_request_code:
      asStr(rec.source_approval_request_code) ?? asStr(rec.request_code),
    source_approval_line_index: asNum(rec.source_approval_line_index),
    active_holder_summary: holderSummary,
    active_holders_count: asInt(
      rec.active_holders_count,
      activeHolders.length > 0
        ? activeHolders.length
        : holderSummary
          ? 1
          : Math.max(0, totalQty - availQty),
    ),
    active_holders: activeHolders,
    last_stocktake_at: asStr(rec.last_stocktake_at),
    last_stocktake_by_display_name:
      asStr(rec.last_stocktake_by_display_name) ?? asStr(rec.last_stocktake_by_name),
    version: Math.max(1, asInt(rec.version, 1)),
    updated_at: asStr(rec.updated_at),
  };
}

export function normalizeAssetHoldingItem(
  raw: unknown,
  fallbackAsset?: AssetListItem | null,
): AssetHoldingItem | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const holdingId = asStr(rec.holding_id) ?? asStr(rec.id);
  const assetId = asStr(rec.asset_id) ?? fallbackAsset?.asset_id ?? "";
  if (!holdingId || !assetId) return null;

  const rawClass = (
    asStr(rec.asset_class) ??
    fallbackAsset?.asset_class ??
    "PHYSICAL"
  ).toUpperCase();
  const assetClass: AssetClass = rawClass === "INTANGIBLE" ? "INTANGIBLE" : "PHYSICAL";
  const rawMode = (
    asStr(rec.tracking_mode) ??
    fallbackAsset?.tracking_mode ??
    "SERIALIZED"
  ).toUpperCase();
  const trackingMode: AssetTrackingMode = rawMode === "BULK" ? "BULK" : "SERIALIZED";
  const rawCat = (
    asStr(rec.cost_category_code) ??
    fallbackAsset?.cost_category_code ??
    "OTHER"
  ).toUpperCase();
  const costCategoryCode: AssetCostCategoryCode = (
    ASSET_COST_CATEGORY_CODES as readonly string[]
  ).includes(rawCat)
    ? (rawCat as AssetCostCategoryCode)
    : "OTHER";

  const rawCond = asStr(rec.return_condition)?.toUpperCase() ?? null;
  const returnCondition: AssetReturnCondition | null =
    rawCond && (ASSET_RETURN_CONDITIONS as readonly string[]).includes(rawCond)
      ? (rawCond as AssetReturnCondition)
      : null;

  return {
    holding_id: holdingId,
    asset_id: assetId,
    asset_code: asStr(rec.asset_code) ?? fallbackAsset?.asset_code ?? assetId,
    display_name:
      asStr(rec.display_name) ??
      asStr(rec.asset_display_name) ??
      asStr(rec.asset_name) ??
      fallbackAsset?.display_name ??
      "Tài sản / CCDC",
    asset_class: assetClass,
    tracking_mode: trackingMode,
    cost_category_code: costCategoryCode,
    branch_id: asStr(rec.branch_id) ?? fallbackAsset?.branch_id ?? null,
    branch_code: asStr(rec.branch_code) ?? fallbackAsset?.branch_code ?? null,
    branch_name: asStr(rec.branch_name) ?? fallbackAsset?.branch_name ?? null,
    warehouse_id: asStr(rec.warehouse_id) ?? fallbackAsset?.warehouse_id ?? null,
    warehouse_code: asStr(rec.warehouse_code) ?? fallbackAsset?.warehouse_code ?? null,
    warehouse_name: asStr(rec.warehouse_name) ?? fallbackAsset?.warehouse_name ?? null,
    holder_person_id: asStr(rec.holder_person_id) ?? asStr(rec.person_id) ?? "",
    holder_display_name:
      asStr(rec.holder_display_name) ??
      asStr(rec.holder_full_name) ??
      asStr(rec.holder_name) ??
      asStr(rec.full_name),
    holder_employee_code:
      asStr(rec.holder_employee_code) ?? asStr(rec.employee_code) ?? asStr(rec.personnel_code),
    holder_phone: asStr(rec.holder_phone) ?? asStr(rec.phone),
    assigned_quantity: Math.max(1, asInt(rec.assigned_quantity, 1)),
    seat_or_sub_identifier: asStr(rec.seat_or_sub_identifier),
    serial_or_imei: asStr(rec.serial_or_imei) ?? fallbackAsset?.serial_or_imei ?? null,
    sim_phone_number: asStr(rec.sim_phone_number) ?? fallbackAsset?.sim_phone_number ?? null,
    sim_carrier: asStr(rec.sim_carrier) ?? fallbackAsset?.sim_carrier ?? null,
    account_identifier:
      asStr(rec.account_identifier) ?? fallbackAsset?.account_identifier ?? null,
    unit_estimated_value_vnd:
      asNum(rec.unit_estimated_value_vnd) ??
      asNum(rec.estimated_value_vnd) ??
      asNum(rec.purchase_cost_vnd) ??
      fallbackAsset?.purchase_cost_vnd ??
      null,
    assigned_at: asStr(rec.assigned_at) ?? "",
    assigned_by_display_name: asStr(rec.assigned_by_display_name),
    acknowledged_at: asStr(rec.acknowledged_at),
    returned_at: asStr(rec.returned_at),
    returned_by_display_name: asStr(rec.returned_by_display_name),
    return_condition: returnCondition,
    returned_to_warehouse_id: asStr(rec.returned_to_warehouse_id),
    returned_to_warehouse_name:
      asStr(rec.returned_to_warehouse_name) ?? asStr(rec.returned_to_warehouse_code),
    handover_note: asStr(rec.handover_note),
    return_note: asStr(rec.return_note),
    version: Math.max(1, asInt(rec.version, 1)),
  };
}

function normalizeBranchOptions(raw: unknown): AssetBranchOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AssetBranchOption[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = asStr(rec.branch_id);
    const code = asStr(rec.branch_code);
    const name = asStr(rec.display_name) ?? asStr(rec.branch_name);
    if (id && code && name) {
      out.push({
        branch_id: id,
        branch_code: code,
        display_name: name,
        branch_kind: asStr(rec.branch_kind) ?? undefined,
      });
    }
  }
  return out;
}

function normalizeWarehouseOptions(raw: unknown): AssetWarehouseOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AssetWarehouseOption[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = asStr(rec.warehouse_id);
    const code = asStr(rec.warehouse_code);
    const name = asStr(rec.display_name) ?? asStr(rec.warehouse_name);
    if (id && code && name) {
      out.push({
        warehouse_id: id,
        branch_id: asStr(rec.branch_id),
        warehouse_code: code,
        display_name: name,
        warehouse_kind: asStr(rec.warehouse_kind) ?? "PHYSICAL",
        active: rec.active !== false,
      });
    }
  }
  return out;
}

export function normalizePersonOptions(raw: unknown): AssetPersonOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AssetPersonOption[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const personId = asStr(rec.person_id);
    const displayName = asStr(rec.full_name) ?? asStr(rec.display_name);
    if (personId && displayName) {
      out.push({
        person_id: personId,
        display_name: displayName,
        employee_code: asStr(rec.employee_code) ?? asStr(rec.personnel_code),
        phone: asStr(rec.phone),
      });
    }
  }
  return out;
}

export function normalizeAssetListResponse(payload: unknown): AssetListResponseData | null {
  const root = unwrapAssetApiPayload(payload);
  if (!root) return null;

  const rawItems = Array.isArray(root.items)
    ? root.items
    : Array.isArray(root.assets)
      ? root.assets
      : null;
  if (!rawItems) return null;

  const items = rawItems
    .map((entry) => normalizeAssetListItem(entry))
    .filter((entry): entry is AssetListItem => entry !== null);

  const viewer = normalizeAssetViewerPermissions(root.viewer ?? root.permissions, false);
  const kpiRec = asRecord(root.kpis) ?? asRecord(root.summary);
  const total = asInt(root.total ?? root.total_count, items.length);

  return {
    viewer,
    kpis: {
      total_assets: asInt(kpiRec?.total_assets, total),
      in_stock_count: asInt(
        kpiRec?.in_stock_count,
        items.filter((i) => i.status === "IN_STOCK").length,
      ),
      in_use_count: asInt(
        kpiRec?.in_use_count,
        items.filter((i) => i.status === "IN_USE").length,
      ),
      intangible_count: asInt(
        kpiRec?.intangible_count,
        items.filter((i) => i.asset_class === "INTANGIBLE").length,
      ),
      pending_intakes_count: asInt(kpiRec?.pending_intakes_count, 0),
      active_holdings_count: asInt(kpiRec?.active_holdings_count, 0),
      stocktake_verified_30d_count: asInt(kpiRec?.stocktake_verified_30d_count, 0),
      stocktake_pending_30d_count: asInt(kpiRec?.stocktake_pending_30d_count, 0),
      stocktake_verified_this_month_count: asInt(kpiRec?.stocktake_verified_this_month_count, 0),
    },
    items,
    total,
    limit: Math.max(1, asInt(root.limit, 50)),
    offset: Math.max(0, asInt(root.offset, 0)),
    branches: normalizeBranchOptions(root.branches ?? root.branch_options),
    warehouses: normalizeWarehouseOptions(root.warehouses ?? root.warehouse_options),
    person_options: normalizePersonOptions(
      root.person_options ?? root.persons ?? root.employee_options,
    ),
  };
}

export function normalizePendingIntakesResponse(payload: unknown): PendingAssetIntakeItem[] | null {
  const root = unwrapAssetApiPayload(payload);
  if (!root) return null;
  const rawList = Array.isArray(root.items)
    ? root.items
    : Array.isArray(root.pending_intakes)
      ? root.pending_intakes
      : null;
  if (!rawList) return null;

  const out: PendingAssetIntakeItem[] = [];
  for (const item of rawList) {
    const rec = asRecord(item);
    if (!rec) continue;
    const requestId = asStr(rec.request_id) ?? asStr(rec.source_approval_request_id);
    const itemName = asStr(rec.item_name) ?? asStr(rec.display_name);
    if (!requestId || !itemName) continue;
    const rawCat = (asStr(rec.cost_category_code) ?? "OTHER").toUpperCase();
    const costCategoryCode: AssetCostCategoryCode = (
      ASSET_COST_CATEGORY_CODES as readonly string[]
    ).includes(rawCat)
      ? (rawCat as AssetCostCategoryCode)
      : "OTHER";
    out.push({
      request_id: requestId,
      request_code: asStr(rec.request_code) ?? requestId.slice(0, 8).toUpperCase(),
      request_title: asStr(rec.request_title) ?? asStr(rec.title),
      line_index: Math.max(0, asInt(rec.line_index, 0)),
      item_name: itemName,
      item_kind: asStr(rec.item_kind) ?? "PHYSICAL_ASSET",
      cost_category_code: costCategoryCode,
      quantity: Math.max(1, asInt(rec.quantity, 1)),
      unit_price_vnd: asNum(rec.unit_price_vnd) ?? asNum(rec.amount_vnd),
      branch_id: asStr(rec.branch_id),
      branch_code: asStr(rec.branch_code),
      branch_name: asStr(rec.branch_name) ?? asStr(rec.branch_display_name),
      warehouse_id: asStr(rec.warehouse_id),
      warehouse_code: asStr(rec.warehouse_code),
      warehouse_name: asStr(rec.warehouse_name),
      intended_recipient_person_id: asStr(rec.intended_recipient_person_id),
      intended_recipient_name: asStr(rec.intended_recipient_name),
      submitted_at: asStr(rec.submitted_at) ?? asStr(rec.completed_at),
    });
  }
  return out;
}

export function normalizePersonHoldingsResponse(
  payload: unknown,
): AssetPersonHoldingsResult | null {
  const root = unwrapAssetApiPayload(payload);
  if (!root) return null;

  const rawActive = Array.isArray(root.active_holdings)
    ? root.active_holdings
    : Array.isArray(root.holdings)
      ? root.holdings.filter((h) => asRecord(h)?.returned_at == null)
      : null;
  if (!rawActive) return null;

  const rawHistorical = Array.isArray(root.historical_holdings)
    ? root.historical_holdings
    : Array.isArray(root.holdings)
      ? root.holdings.filter((h) => asRecord(h)?.returned_at != null)
      : [];

  const activeHoldings = rawActive
    .map((entry) => normalizeAssetHoldingItem(entry))
    .filter((entry): entry is AssetHoldingItem => entry !== null);
  const historicalHoldings = rawHistorical
    .map((entry) => normalizeAssetHoldingItem(entry))
    .filter((entry): entry is AssetHoldingItem => entry !== null);

  const sumRec = asRecord(root.summary);
  const fallbackValue = activeHoldings.reduce((acc, h) => {
    const unitVal = h.unit_estimated_value_vnd ?? 0;
    return acc + unitVal * h.assigned_quantity;
  }, 0);

  return {
    person_id: asStr(root.person_id),
    active_holdings: activeHoldings,
    historical_holdings: historicalHoldings,
    summary: {
      active_count: asInt(sumRec?.active_count, activeHoldings.length),
      unacknowledged_count: asInt(
        sumRec?.unacknowledged_count,
        activeHoldings.filter((h) => !h.acknowledged_at).length,
      ),
      total_estimated_value_vnd:
        asNum(sumRec?.total_estimated_value_vnd) ?? fallbackValue,
    },
  };
}

export function normalizeAssetDetailResponse(
  payload: unknown,
): AssetDetailResponseData | null {
  const root = unwrapAssetApiPayload(payload);
  if (!root) return null;

  const asset = normalizeAssetListItem(root.asset ?? root.profile ?? root);
  if (!asset) return null;

  const viewer = normalizeAssetViewerPermissions(root.viewer ?? root.permissions, false);

  let activeHoldings: AssetHoldingItem[] = [];
  let historicalHoldings: AssetHoldingItem[] = [];
  if (Array.isArray(root.active_holdings)) {
    activeHoldings = root.active_holdings
      .map((h) => normalizeAssetHoldingItem(h, asset))
      .filter((h): h is AssetHoldingItem => h !== null);
  }
  if (Array.isArray(root.historical_holdings)) {
    historicalHoldings = root.historical_holdings
      .map((h) => normalizeAssetHoldingItem(h, asset))
      .filter((h): h is AssetHoldingItem => h !== null);
  }
  if (
    activeHoldings.length === 0 &&
    historicalHoldings.length === 0 &&
    Array.isArray(root.holdings)
  ) {
    for (const rawH of root.holdings) {
      const h = normalizeAssetHoldingItem(rawH, asset);
      if (!h) continue;
      if (h.returned_at) {
        historicalHoldings.push(h);
      } else {
        activeHoldings.push(h);
      }
    }
  }

  const rawAttachments = Array.isArray(root.attachments) ? root.attachments : [];
  const attachments: AssetAttachmentItem[] = [];
  for (const rawAtt of rawAttachments) {
    const rec = asRecord(rawAtt);
    if (!rec) continue;
    const attId = asStr(rec.attachment_id);
    if (!attId) continue;
    attachments.push({
      attachment_id: attId,
      category: asStr(rec.category) ?? "GENERAL",
      title: asStr(rec.title) ?? asStr(rec.file_name) ?? "Tệp đính kèm",
      file_name: asStr(rec.file_name) ?? "attachment",
      mime_type: asStr(rec.mime_type) ?? "application/octet-stream",
      byte_size: asInt(rec.byte_size, 0),
      uploaded_by_display_name: asStr(rec.uploaded_by_display_name),
      created_at: asStr(rec.created_at) ?? "",
    });
  }

  const rawEvents = Array.isArray(root.events) ? root.events : [];
  const events: AssetTimelineEventItem[] = [];
  for (const rawEv of rawEvents) {
    const rec = asRecord(rawEv);
    if (!rec) continue;
    const evId = asStr(rec.event_id) ?? asStr(rec.id);
    if (!evId) continue;
    events.push({
      event_id: evId,
      event_kind: asStr(rec.event_kind) ?? "ASSET_UPDATED",
      summary: asStr(rec.summary) ?? asStr(rec.note) ?? "Cập nhật tài sản",
      actor_display_name: asStr(rec.actor_display_name),
      occurred_at: asStr(rec.occurred_at) ?? asStr(rec.created_at) ?? "",
    });
  }

  return {
    viewer,
    asset,
    active_holdings: activeHoldings,
    historical_holdings: historicalHoldings,
    attachments,
    events,
    branches: normalizeBranchOptions(root.branches ?? root.branch_options),
    warehouses: normalizeWarehouseOptions(root.warehouses ?? root.warehouse_options),
    person_options: normalizePersonOptions(
      root.person_options ?? root.persons ?? root.employee_options,
    ),
  };
}

// ---------------------------------------------------------------------------
// API Error Classifier
// ---------------------------------------------------------------------------

export type AssetApiFailure = {
  kind:
    | "unauthenticated"
    | "forbidden"
    | "not_found"
    | "conflict"
    | "secret_forbidden"
    | "invalid"
    | "unavailable";
  isVersionConflict: boolean;
  code: string | null;
  message: string;
  rotateIdempotencyKey: boolean;
};

export function classifyAssetApiFailure(
  status: number,
  payload: unknown,
): AssetApiFailure {
  const rec = asRecord(payload);
  const errObj = asRecord(rec?.error);
  const rawCode = asStr(errObj?.code) ?? asStr(rec?.code);
  const serverMessage = asStr(errObj?.message) ?? asStr(rec?.message);

  if (rawCode === "ASSET_SECRET_FORBIDDEN") {
    return {
      kind: "secret_forbidden",
      isVersionConflict: false,
      code: rawCode,
      message: SECRET_FORBIDDEN_WARNING_MESSAGE,
      rotateIdempotencyKey: true,
    };
  }
  if (status === 401 || rawCode === "UNAUTHENTICATED") {
    return {
      kind: "unauthenticated",
      isVersionConflict: false,
      code: rawCode ?? "UNAUTHENTICATED",
      message: serverMessage ?? "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
      rotateIdempotencyKey: false,
    };
  }
  if (status === 403) {
    return {
      kind: "forbidden",
      isVersionConflict: false,
      code: rawCode,
      message: serverMessage ?? "Bạn không có quyền thực hiện thao tác này trên Kho & Tài sản.",
      rotateIdempotencyKey: true,
    };
  }
  if (status === 404) {
    return {
      kind: "not_found",
      isVersionConflict: false,
      code: rawCode,
      message: serverMessage ?? "Không tìm thấy hồ sơ tài sản hoặc kho trực thuộc.",
      rotateIdempotencyKey: true,
    };
  }
  if (status === 409 || (rawCode !== null && rawCode.includes("CONFLICT"))) {
    const isVersionConflict =
      rawCode !== null && (rawCode.includes("VERSION") || rawCode.includes("OCC"));
    return {
      kind: "conflict",
      isVersionConflict,
      code: rawCode ?? "CONFLICT",
      message:
        serverMessage ??
        (isVersionConflict
          ? "Dữ liệu tài sản vừa được cập nhật ở phiên khác. Vui lòng tải lại dữ liệu mới nhất."
          : "Xung đột dữ liệu hoặc số lượng tồn kho không đủ. Vui lòng kiểm tra lại."),
      rotateIdempotencyKey: true,
    };
  }
  if (status === 400 || status === 422) {
    return {
      kind: "invalid",
      isVersionConflict: false,
      code: rawCode,
      message: serverMessage ?? "Thông tin gửi lên chưa hợp lệ. Vui lòng kiểm tra lại.",
      rotateIdempotencyKey: true,
    };
  }
  return {
    kind: "unavailable",
    isVersionConflict: false,
    code: rawCode,
    message: serverMessage ?? "Hệ thống Kho & Tài sản tạm thời gián đoạn. Vui lòng thử lại.",
    rotateIdempotencyKey: false,
  };
}

// ---------------------------------------------------------------------------
// List Filter URL Builder
// ---------------------------------------------------------------------------

export type AssetListFilterState = {
  scope: "MY_HOLDINGS" | "COMPANY";
  branchId: string;
  warehouseId: string;
  assetClass: "ALL" | AssetClass;
  status: "ALL" | AssetStatus;
  costCategoryCode: "ALL" | AssetCostCategoryCode;
  stocktakeFilter?: AssetStocktakeFilter;
  q: string;
  limit: number;
  offset: number;
};

export function buildAssetListUrl(filters: AssetListFilterState): string {
  const params = new URLSearchParams();
  params.set("scope", filters.scope);
  if (filters.branchId) params.set("branch_id", filters.branchId);
  if (filters.warehouseId) params.set("warehouse_id", filters.warehouseId);
  if (filters.assetClass !== "ALL") params.set("asset_class", filters.assetClass);
  if (filters.status !== "ALL") params.set("status", filters.status);
  if (filters.costCategoryCode !== "ALL") {
    params.set("cost_category_code", filters.costCategoryCode);
  }
  if (filters.stocktakeFilter && filters.stocktakeFilter !== "ALL") {
    params.set("stocktake_filter", filters.stocktakeFilter);
  }
  if (filters.q.trim()) params.set("q", filters.q.trim());
  params.set("limit", String(filters.limit));
  params.set("offset", String(filters.offset));
  return `/api/assets?${params.toString()}`;
}

export function buildActiveHoldingsUrl(filters: {
  branchId?: string;
  warehouseId?: string;
  holderPersonId?: string;
  assetId?: string;
  assetClass?: "ALL" | AssetClass;
  costCategoryCode?: "ALL" | AssetCostCategoryCode;
  ackState?: AssetHoldingAckState;
  q?: string;
  limit: number;
  offset: number;
}): string {
  const params = new URLSearchParams();
  if (filters.branchId) params.set("branch_id", filters.branchId);
  if (filters.warehouseId) params.set("warehouse_id", filters.warehouseId);
  if (filters.holderPersonId) params.set("holder_person_id", filters.holderPersonId);
  if (filters.assetId) params.set("asset_id", filters.assetId);
  if (filters.assetClass && filters.assetClass !== "ALL") {
    params.set("asset_class", filters.assetClass);
  }
  if (filters.costCategoryCode && filters.costCategoryCode !== "ALL") {
    params.set("cost_category_code", filters.costCategoryCode);
  }
  if (filters.ackState && filters.ackState !== "ALL") {
    params.set("ack_state", filters.ackState);
  }
  if (filters.q?.trim()) params.set("q", filters.q.trim());
  params.set("limit", String(filters.limit));
  params.set("offset", String(filters.offset));
  return `/api/assets/holdings?${params.toString()}`;
}

export function normalizeActiveHoldingsResponse(
  payload: unknown,
): AssetActiveHoldingsResponseData | null {
  const root = unwrapAssetApiPayload(payload);
  if (!root || !Array.isArray(root.items)) return null;

  const items: AssetActiveHoldingsListItem[] = [];
  for (const raw of root.items) {
    const base = normalizeAssetHoldingItem(raw);
    const rec = asRecord(raw);
    if (!base || !rec) continue;
    const rawStatus = (asStr(rec.status) ?? "IN_USE").toUpperCase();
    const assetStatus: AssetStatus = (ASSET_STATUSES as readonly string[]).includes(rawStatus)
      ? (rawStatus as AssetStatus)
      : "IN_USE";
    items.push({
      ...base,
      holder_job_title: asStr(rec.holder_job_title),
      holder_status: asStr(rec.holder_status),
      brand_model: asStr(rec.brand_model),
      asset_status: assetStatus,
      purchase_cost_vnd: asNum(rec.purchase_cost_vnd),
      estimated_value_vnd: asNum(rec.estimated_value_vnd),
      total_quantity: Math.max(1, asInt(rec.total_quantity, 1)),
      available_quantity: Math.max(0, asInt(rec.available_quantity, 0)),
    });
  }

  const viewer = normalizeAssetViewerPermissions(root.viewer ?? root.access, false);
  const sumRec = asRecord(root.summary);
  const total = asInt(root.total ?? root.total_count, items.length);

  return {
    viewer,
    summary: {
      active_holdings_count: asInt(sumRec?.active_holdings_count, total),
      unacknowledged_count: asInt(
        sumRec?.unacknowledged_count,
        items.filter((i) => !i.acknowledged_at).length,
      ),
      acknowledged_count: asInt(
        sumRec?.acknowledged_count,
        items.filter((i) => Boolean(i.acknowledged_at)).length,
      ),
      distinct_holders_count: asInt(sumRec?.distinct_holders_count, 0),
      total_estimated_value_vnd: asNum(sumRec?.total_estimated_value_vnd) ?? 0,
    },
    items,
    total,
    limit: Math.max(1, asInt(root.limit, 50)),
    offset: Math.max(0, asInt(root.offset, 0)),
    branches: normalizeBranchOptions(root.branches ?? root.branch_options),
    warehouses: normalizeWarehouseOptions(root.warehouses ?? root.warehouse_options),
    person_options: normalizePersonOptions(
      root.person_options ?? root.persons ?? root.employee_options,
    ),
  };
}

// ---------------------------------------------------------------------------
// Bulk Partial Assignment Math & Payload Builders
// ---------------------------------------------------------------------------

export function computeBulkAssignmentAvailability(input: {
  trackingMode: AssetTrackingMode;
  totalQuantity: number;
  availableQuantity: number;
  requestedQuantity: number;
}): {
  valid: boolean;
  inUseBefore: number;
  maxAssignable: number;
  remainingAfterAssign: number;
  nextStatus: AssetStatus;
  errorMessage: string | null;
} {
  const total = Math.max(1, Math.trunc(input.totalQuantity));
  const avail = Math.max(0, Math.min(total, Math.trunc(input.availableQuantity)));
  const inUseBefore = Math.max(0, total - avail);
  const maxAssignable = input.trackingMode === "SERIALIZED" ? Math.min(1, avail) : avail;

  if (avail <= 0) {
    return {
      valid: false,
      inUseBefore,
      maxAssignable: 0,
      remainingAfterAssign: 0,
      nextStatus: "IN_USE",
      errorMessage: "Tài sản hiện không còn số lượng trống trong kho để cấp phát thêm.",
    };
  }

  if (
    !Number.isSafeInteger(input.requestedQuantity) ||
    input.requestedQuantity < 1
  ) {
    return {
      valid: false,
      inUseBefore,
      maxAssignable,
      remainingAfterAssign: avail,
      nextStatus: avail > 0 ? "IN_STOCK" : "IN_USE",
      errorMessage: "Số lượng cấp phát phải là số nguyên lớn hơn hoặc bằng 1.",
    };
  }

  if (input.trackingMode === "SERIALIZED" && input.requestedQuantity !== 1) {
    return {
      valid: false,
      inUseBefore,
      maxAssignable,
      remainingAfterAssign: avail,
      nextStatus: "IN_USE",
      errorMessage: "Tài sản quản lý đơn chiếc (SERIALIZED) chỉ được bàn giao số lượng đúng bằng 1.",
    };
  }

  if (input.requestedQuantity > maxAssignable) {
    return {
      valid: false,
      inUseBefore,
      maxAssignable,
      remainingAfterAssign: avail,
      nextStatus: "IN_STOCK",
      errorMessage: `Số lượng yêu cầu (${input.requestedQuantity}) vượt quá tồn kho khả dụng (${maxAssignable}).`,
    };
  }

  const remainingAfterAssign = avail - input.requestedQuantity;
  return {
    valid: true,
    inUseBefore,
    maxAssignable,
    remainingAfterAssign,
    nextStatus: remainingAfterAssign === 0 ? "IN_USE" : "IN_STOCK",
    errorMessage: null,
  };
}

export type UpsertAssetFormDraft = {
  branchId: string;
  warehouseId: string;
  assetClass: AssetClass;
  trackingMode: AssetTrackingMode;
  costCategoryCode: AssetCostCategoryCode;
  displayName: string;
  description: string;
  totalQuantity: string;
  purchaseCostVnd: string;
  purchaseDate: string;
  vendorName: string;
  serialOrImei: string;
  brandModel: string;
  warrantyExpiresOn: string;
  simPhoneNumber: string;
  simCarrier: string;
  simKind: AssetSimKind;
  accountIdentifier: string;
  credentialVaultRef: string;
  billingCycle: AssetBillingCycle;
  renewalCostVnd: string;
  expiresOn: string;
  autoRenew: boolean;
};

export const INITIAL_UPSERT_ASSET_DRAFT: UpsertAssetFormDraft = {
  branchId: "",
  warehouseId: "",
  assetClass: "PHYSICAL",
  trackingMode: "SERIALIZED",
  costCategoryCode: "IT_HARDWARE",
  displayName: "",
  description: "",
  totalQuantity: "1",
  purchaseCostVnd: "",
  purchaseDate: "",
  vendorName: "",
  serialOrImei: "",
  brandModel: "",
  warrantyExpiresOn: "",
  simPhoneNumber: "",
  simCarrier: "Viettel",
  simKind: "PHYSICAL_SIM",
  accountIdentifier: "",
  credentialVaultRef: "",
  billingCycle: "YEARLY",
  renewalCostVnd: "",
  expiresOn: "",
  autoRenew: false,
};

export function assetItemToEditDraft(asset: AssetListItem): UpsertAssetFormDraft {
  return {
    branchId: asset.branch_id,
    warehouseId: asset.warehouse_id,
    assetClass: asset.asset_class,
    trackingMode: asset.tracking_mode,
    costCategoryCode: asset.cost_category_code,
    displayName: asset.display_name,
    description: asset.description,
    totalQuantity: String(asset.total_quantity),
    purchaseCostVnd:
      asset.purchase_cost_vnd !== null ? String(Math.round(asset.purchase_cost_vnd)) : "",
    purchaseDate: asset.purchase_date ?? "",
    vendorName: asset.vendor_name ?? "",
    serialOrImei: asset.serial_or_imei ?? "",
    brandModel: asset.brand_model ?? "",
    warrantyExpiresOn: asset.warranty_expires_on ?? "",
    simPhoneNumber: asset.sim_phone_number ?? "",
    simCarrier: asset.sim_carrier ?? "Viettel",
    simKind: asset.sim_kind === "ESIM" ? "ESIM" : "PHYSICAL_SIM",
    accountIdentifier: asset.account_identifier ?? "",
    credentialVaultRef: asset.credential_vault_ref ?? "",
    billingCycle: (ASSET_BILLING_CYCLES as readonly string[]).includes(
      asset.billing_cycle ?? "",
    )
      ? (asset.billing_cycle as AssetBillingCycle)
      : "YEARLY",
    renewalCostVnd:
      asset.renewal_cost_vnd !== null ? String(Math.round(asset.renewal_cost_vnd)) : "",
    expiresOn: asset.expires_on ?? "",
    autoRenew: asset.auto_renew,
  };
}

function parseOptionalVnd(
  raw: string,
  label: string,
): { ok: true; value: number | null } | { ok: false; message: string } {
  const cleaned = raw.replace(/[.,\s]/g, "").trim();
  if (cleaned === "") return { ok: true, value: null };
  if (!/^\d+$/.test(cleaned)) {
    return { ok: false, message: `${label} phải là số nguyên VNĐ không âm.` };
  }
  const num = Number(cleaned);
  if (!Number.isSafeInteger(num) || num < 0) {
    return { ok: false, message: `${label} không hợp lệ.` };
  }
  return { ok: true, value: num };
}

export function buildUpsertAssetPayload(
  draft: UpsertAssetFormDraft,
  options?: { expectedVersion?: number },
):
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; message: string; secretBlocked?: boolean } {
  const secretCheck = findSecretViolationInRecord({
    display_name: draft.displayName,
    description: draft.description,
    vendor_name: draft.vendorName,
    serial_or_imei: draft.serialOrImei,
    brand_model: draft.brandModel,
    sim_phone_number: draft.simPhoneNumber,
    sim_carrier: draft.simCarrier,
    account_identifier: draft.accountIdentifier,
    credential_vault_ref: draft.credentialVaultRef,
  });
  if (secretCheck.blocked) {
    return {
      ok: false,
      message: secretCheck.message ?? SECRET_FORBIDDEN_WARNING_MESSAGE,
      secretBlocked: true,
    };
  }

  if (!draft.branchId.trim()) {
    return { ok: false, message: "Vui lòng chọn Chi nhánh / HO quản lý tài sản." };
  }
  if (!draft.warehouseId.trim()) {
    return { ok: false, message: "Vui lòng chọn Kho lưu trữ thuộc đơn vị." };
  }
  const displayName = draft.displayName.trim();
  if (!displayName) {
    return { ok: false, message: "Vui lòng nhập tên tài sản / CCDC / bản quyền." };
  }

  const effectiveMode: AssetTrackingMode =
    draft.trackingMode === "BULK" ? "BULK" : "SERIALIZED";
  let totalQuantity = 1;
  if (effectiveMode === "BULK") {
    const qtyTrim = draft.totalQuantity.trim();
    if (!/^\d+$/.test(qtyTrim) || Number(qtyTrim) < 1) {
      return { ok: false, message: "Tổng số lượng lô (BULK) phải là số nguyên từ 1 trở lên." };
    }
    totalQuantity = Number(qtyTrim);
  }

  const purchaseCost = parseOptionalVnd(draft.purchaseCostVnd, "Nguyên giá mua sắm");
  if (!purchaseCost.ok) return purchaseCost;

  const renewalCost = parseOptionalVnd(draft.renewalCostVnd, "Chi phí gia hạn");
  if (!renewalCost.ok) return renewalCost;

  const isTelecomSim = draft.costCategoryCode === "TELECOM_SIM";
  if (isTelecomSim && draft.simPhoneNumber.trim() !== "") {
    const digits = draft.simPhoneNumber.replace(/[^0-9]/g, "");
    if (digits.length < 8 || digits.length > 15) {
      return {
        ok: false,
        message: "Số thuê bao SIM công vụ phải chứa từ 8 đến 15 chữ số.",
      };
    }
  }

  const body: Record<string, unknown> = {
    branch_id: draft.branchId.trim(),
    warehouse_id: draft.warehouseId.trim(),
    asset_class: draft.assetClass,
    tracking_mode: effectiveMode,
    cost_category_code: draft.costCategoryCode,
    display_name: displayName,
    description: draft.description.trim(),
    total_quantity: totalQuantity,
    purchase_cost_vnd: purchaseCost.value,
    purchase_date: draft.purchaseDate.trim() || null,
    vendor_name: draft.vendorName.trim() || null,
  };

  if (draft.assetClass === "PHYSICAL") {
    body.serial_or_imei = draft.serialOrImei.trim() || null;
    body.brand_model = draft.brandModel.trim() || null;
    body.warranty_expires_on = draft.warrantyExpiresOn.trim() || null;
    if (isTelecomSim) {
      body.sim_phone_number = draft.simPhoneNumber.trim() || null;
      body.sim_carrier = draft.simCarrier.trim() || null;
      body.sim_kind = draft.simKind;
    }
  } else {
    body.account_identifier = draft.accountIdentifier.trim() || null;
    body.credential_vault_ref = draft.credentialVaultRef.trim() || null;
    body.billing_cycle = draft.billingCycle;
    body.renewal_cost_vnd = renewalCost.value;
    body.expires_on = draft.expiresOn.trim() || null;
    body.auto_renew = draft.autoRenew;
  }

  if (typeof options?.expectedVersion === "number") {
    body.expected_version = options.expectedVersion;
  }

  return { ok: true, body };
}

export type IntakeFromApprovalFormDraft = {
  requestId: string;
  lineIndex: number;
  itemKind: string;
  costCategoryCode: AssetCostCategoryCode;
  warehouseId: string;
  trackingMode: AssetTrackingMode;
  quantity: string;
  serialOrImei: string;
  simPhoneNumber: string;
  simCarrier: string;
  simKind: AssetSimKind;
  accountIdentifier: string;
  credentialVaultRef: string;
  expiresOn: string;
  warrantyExpiresOn: string;
  handoverImmediately: boolean;
  assignToPersonId: string;
  assignedQuantity: string;
  handoverNote: string;
};

export function buildIntakeFromApprovalPayload(
  draft: IntakeFromApprovalFormDraft,
):
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; message: string; secretBlocked?: boolean } {
  const secretCheck = findSecretViolationInRecord({
    serial_or_imei: draft.serialOrImei,
    sim_phone_number: draft.simPhoneNumber,
    sim_carrier: draft.simCarrier,
    account_identifier: draft.accountIdentifier,
    credential_vault_ref: draft.credentialVaultRef,
    handover_note: draft.handoverNote,
  });
  if (secretCheck.blocked) {
    return {
      ok: false,
      message: secretCheck.message ?? SECRET_FORBIDDEN_WARNING_MESSAGE,
      secretBlocked: true,
    };
  }

  if (!draft.requestId.trim()) {
    return { ok: false, message: "Thiếu mã đề xuất mua sắm nguồn." };
  }
  if (!draft.warehouseId.trim()) {
    return { ok: false, message: "Vui lòng chọn Kho Chi nhánh tiếp nhận tài sản." };
  }

  const qtyTrim = draft.quantity.trim();
  if (!/^\d+$/.test(qtyTrim) || Number(qtyTrim) < 1) {
    return { ok: false, message: "Số lượng thực nhận phải là số nguyên từ 1 trở lên." };
  }
  const quantity = draft.trackingMode === "SERIALIZED" ? 1 : Number(qtyTrim);

  const body: Record<string, unknown> = {
    request_id: draft.requestId.trim(),
    line_index: draft.lineIndex,
    warehouse_id: draft.warehouseId.trim(),
    tracking_mode: draft.trackingMode,
    quantity,
  };

  if (draft.serialOrImei.trim()) body.serial_or_imei = draft.serialOrImei.trim();
  if (draft.warrantyExpiresOn.trim()) {
    body.warranty_expires_on = draft.warrantyExpiresOn.trim();
  }
  if (draft.costCategoryCode === "TELECOM_SIM") {
    if (draft.simPhoneNumber.trim()) body.sim_phone_number = draft.simPhoneNumber.trim();
    if (draft.simCarrier.trim()) body.sim_carrier = draft.simCarrier.trim();
    body.sim_kind = draft.simKind;
  }
  if (draft.itemKind === "INTANGIBLE_ASSET") {
    if (draft.accountIdentifier.trim()) {
      body.account_identifier = draft.accountIdentifier.trim();
    }
    if (draft.credentialVaultRef.trim()) {
      body.credential_vault_ref = draft.credentialVaultRef.trim();
    }
    if (draft.expiresOn.trim()) body.expires_on = draft.expiresOn.trim();
  }

  if (draft.handoverImmediately) {
    if (!draft.assignToPersonId.trim()) {
      return {
        ok: false,
        message: "Vui lòng chọn cá nhân nhận bàn giao (hoặc bỏ tích bàn giao ngay).",
      };
    }
    const assignQtyTrim = draft.assignedQuantity.trim();
    if (!/^\d+$/.test(assignQtyTrim) || Number(assignQtyTrim) < 1) {
      return { ok: false, message: "Số lượng bàn giao cá nhân phải từ 1 trở lên." };
    }
    const assignedQuantity =
      draft.trackingMode === "SERIALIZED" ? 1 : Number(assignQtyTrim);
    if (assignedQuantity > quantity) {
      return {
        ok: false,
        message: `Số lượng bàn giao (${assignedQuantity}) không được vượt quá số lượng nhập kho (${quantity}).`,
      };
    }
    body.assign_to_person_id = draft.assignToPersonId.trim();
    body.assigned_quantity = assignedQuantity;
    if (draft.handoverNote.trim()) body.handover_note = draft.handoverNote.trim();
  }

  return { ok: true, body };
}

export function buildAssignAssetPayload(input: {
  holderPersonId: string;
  assignedQuantity: string;
  seatOrSubIdentifier: string;
  handoverNote: string;
  asset: Pick<AssetListItem, "tracking_mode" | "total_quantity" | "available_quantity">;
}):
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; message: string; secretBlocked?: boolean } {
  const secretCheck = findSecretViolationInRecord({
    seat_or_sub_identifier: input.seatOrSubIdentifier,
    handover_note: input.handoverNote,
  });
  if (secretCheck.blocked) {
    return {
      ok: false,
      message: secretCheck.message ?? SECRET_FORBIDDEN_WARNING_MESSAGE,
      secretBlocked: true,
    };
  }

  if (!input.holderPersonId.trim()) {
    return { ok: false, message: "Vui lòng chọn nhân sự nhận bàn giao CCDC / tài sản." };
  }

  const qtyNum = /^\d+$/.test(input.assignedQuantity.trim())
    ? Number(input.assignedQuantity.trim())
    : NaN;
  const math = computeBulkAssignmentAvailability({
    trackingMode: input.asset.tracking_mode,
    totalQuantity: input.asset.total_quantity,
    availableQuantity: input.asset.available_quantity,
    requestedQuantity: qtyNum,
  });
  if (!math.valid) {
    return { ok: false, message: math.errorMessage ?? "Số lượng bàn giao không hợp lệ." };
  }

  const body: Record<string, unknown> = {
    holder_person_id: input.holderPersonId.trim(),
    assigned_quantity: qtyNum,
  };
  if (input.seatOrSubIdentifier.trim()) {
    body.seat_or_sub_identifier = input.seatOrSubIdentifier.trim();
  }
  if (input.handoverNote.trim()) {
    body.handover_note = input.handoverNote.trim();
  }
  return { ok: true, body };
}

export function buildReturnAssetPayload(input: {
  holdingId: string;
  expectedVersion: number;
  returnCondition: AssetReturnCondition;
  returnedToWarehouseId: string;
  returnNote: string;
}):
  | { ok: true; body: Record<string, unknown> }
  | { ok: false; message: string } {
  const secretCheck = detectForbiddenSecretPattern(input.returnNote);
  if (secretCheck.blocked) {
    return { ok: false, message: secretCheck.message ?? SECRET_FORBIDDEN_WARNING_MESSAGE };
  }
  if (!input.holdingId.trim()) {
    return { ok: false, message: "Không xác định được bản ghi bàn giao cần thu hồi." };
  }

  const body: Record<string, unknown> = {
    holding_id: input.holdingId.trim(),
    expected_version: input.expectedVersion,
    return_condition: input.returnCondition,
  };
  if (input.returnedToWarehouseId.trim()) {
    body.returned_to_warehouse_id = input.returnedToWarehouseId.trim();
  }
  if (input.returnNote.trim()) {
    body.return_note = input.returnNote.trim();
  }
  return { ok: true, body };
}

// ---------------------------------------------------------------------------
// Phase 5 Offboarding Red Guard Validator
// ---------------------------------------------------------------------------

export const OFFBOARDING_ASSET_OVERRIDE_MIN_LENGTH = 5;

export function validateOffboardingAssetGuard(input: {
  isDeactivating: boolean;
  activeHoldingsCount: number;
  overrideConfirmed: boolean;
  overrideReason: string;
}): {
  allowed: boolean;
  requiresOverride: boolean;
  overrideReasonToSend: string | null;
  errorMessage: string | null;
} {
  if (!input.isDeactivating || input.activeHoldingsCount <= 0) {
    return {
      allowed: true,
      requiresOverride: false,
      overrideReasonToSend: null,
      errorMessage: null,
    };
  }
  if (!input.overrideConfirmed) {
    return {
      allowed: false,
      requiresOverride: true,
      overrideReasonToSend: null,
      errorMessage:
        "Nhân sự vẫn đang giữ CCDC / tài sản chưa thu hồi về kho chi nhánh. Vui lòng thu hồi trước hoặc tích xác nhận ngoại lệ kèm lý do.",
    };
  }
  const trimmed = input.overrideReason.trim();
  if (trimmed.length < OFFBOARDING_ASSET_OVERRIDE_MIN_LENGTH) {
    return {
      allowed: false,
      requiresOverride: true,
      overrideReasonToSend: null,
      errorMessage: `Lý do xác nhận ngoại lệ chưa thu hồi tài sản phải có tối thiểu ${OFFBOARDING_ASSET_OVERRIDE_MIN_LENGTH} ký tự.`,
    };
  }
  const secretCheck = detectForbiddenSecretPattern(trimmed);
  if (secretCheck.blocked) {
    return {
      allowed: false,
      requiresOverride: true,
      overrideReasonToSend: null,
      errorMessage: SECRET_FORBIDDEN_WARNING_MESSAGE,
    };
  }
  return {
    allowed: true,
    requiresOverride: true,
    overrideReasonToSend: trimmed,
    errorMessage: null,
  };
}

// ---------------------------------------------------------------------------
// Standards-Compliant ISO/IEC 18004 QR Code Matrix & Printable SVG Sticker
// (Versions 1–5, Error Correction Level L, Mask 0 — Zero npm dependencies)
// ---------------------------------------------------------------------------

type QrVersionSpec = {
  readonly version: number;
  readonly size: number;
  readonly dataCodewords: number;
  readonly ecCodewords: number;
  readonly alignCenter: number | null;
};

const QR_VERSION_L_SPECS: readonly QrVersionSpec[] = [
  { version: 1, size: 21, dataCodewords: 19, ecCodewords: 7, alignCenter: null },
  { version: 2, size: 25, dataCodewords: 34, ecCodewords: 10, alignCenter: 18 },
  { version: 3, size: 29, dataCodewords: 55, ecCodewords: 15, alignCenter: 22 },
  { version: 4, size: 33, dataCodewords: 80, ecCodewords: 20, alignCenter: 26 },
  { version: 5, size: 37, dataCodewords: 108, ecCodewords: 26, alignCenter: 30 },
];

const GF_EXP = new Uint8Array(256);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if ((x & 0x100) !== 0) {
      x ^= 0x11d;
    }
  }
  GF_EXP[255] = GF_EXP[0];
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[(GF_LOG[a] + GF_LOG[b]) % 255];
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function computeRsRemainder(data: Uint8Array, ecDegree: number): Uint8Array {
  const gen = buildRsGenerator(ecDegree);
  const rem = new Uint8Array(ecDegree);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecDegree - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecDegree; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

export function encodeQrCodeMatrix(rawText: string): {
  size: number;
  version: number;
  modules: ReadonlyArray<ReadonlyArray<boolean>>;
} {
  const utf8 = new TextEncoder().encode(rawText.trim() || "/assets");
  // Max capacity of V5-L in Byte mode is 106 bytes (108 - 2 header bytes).
  const payload = utf8.length <= 106 ? utf8 : utf8.slice(0, 106);

  const spec =
    QR_VERSION_L_SPECS.find((s) => payload.length + 2 <= s.dataCodewords) ??
    QR_VERSION_L_SPECS[QR_VERSION_L_SPECS.length - 1];

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + 8-bit byte count
  pushBits(0b0100, 4);
  pushBits(payload.length, 8);
  for (const byte of payload) {
    pushBits(byte, 8);
  }

  const maxDataBits = spec.dataCodewords * 8;
  const terminatorLen = Math.min(4, maxDataBits - bits.length);
  pushBits(0, terminatorLen);
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const dataBytes = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let b = 0;
    for (let j = 0; j < 8; j += 1) {
      b = (b << 1) | bits[i * 8 + j];
    }
    dataBytes[i] = b;
  }
  const padBytes = [0xec, 0x11];
  for (let i = bits.length / 8, p = 0; i < spec.dataCodewords; i += 1, p += 1) {
    dataBytes[i] = padBytes[p % 2];
  }

  const ecBytes = computeRsRemainder(dataBytes, spec.ecCodewords);
  const allCodewords = new Uint8Array(spec.dataCodewords + spec.ecCodewords);
  allCodewords.set(dataBytes, 0);
  allCodewords.set(ecBytes, spec.dataCodewords);

  const size = spec.size;
  const modules: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false),
  );
  const isFunc: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false),
  );

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark;
    isFunc[r][c] = true;
  };

  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const isInside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        const dark = isInside && (dist === 3 || dist <= 1);
        setFunc(top + dr, left + dc, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment pattern for V2..V5
  if (spec.alignCenter !== null) {
    const cy = spec.alignCenter;
    const cx = spec.alignCenter;
    for (let dr = -2; dr <= 2; dr += 1) {
      for (let dc = -2; dc <= 2; dc += 1) {
        setFunc(cy + dr, cx + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
      }
    }
  }

  // Dark module
  setFunc(size - 8, 8, true);

  // Format information for Level L (01) + Mask 0 (000) => 15-bit BCH 0x77c4
  const FORMAT_L_MASK0 = 0x77c4;
  const fmtBit = (i: number) => ((FORMAT_L_MASK0 >>> i) & 1) !== 0;

  for (let i = 0; i <= 5; i += 1) setFunc(i, 8, fmtBit(i));
  setFunc(7, 8, fmtBit(6));
  setFunc(8, 8, fmtBit(7));
  setFunc(8, 7, fmtBit(8));
  for (let i = 9; i <= 14; i += 1) setFunc(8, 14 - i, fmtBit(i));

  for (let i = 0; i <= 7; i += 1) setFunc(8, size - 1 - i, fmtBit(i));
  for (let i = 8; i <= 14; i += 1) setFunc(size - 15 + i, 8, fmtBit(i));

  // Zigzag data placement + Mask 0 ((r + c) % 2 === 0)
  let bitIdx = 0;
  const totalBits = allCodewords.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (let offset = 0; offset < 2; offset += 1) {
        const c = right - offset;
        if (isFunc[r][c]) continue;
        let dark = false;
        if (bitIdx < totalBits) {
          const byte = allCodewords[bitIdx >>> 3];
          dark = ((byte >>> (7 - (bitIdx & 7))) & 1) !== 0;
          bitIdx += 1;
        }
        if ((r + c) % 2 === 0) {
          dark = !dark;
        }
        modules[r][c] = dark;
      }
    }
    upward = !upward;
  }

  return { size, version: spec.version, modules };
}

export type AssetQrStickerModel = {
  readonly brandLabel: string;
  readonly assetCode: string;
  readonly displayName: string;
  readonly branchLabel: string;
  readonly warehouseCode: string | null;
  readonly identifierLine: string | null;
  readonly scanUrl: string;
  readonly qrSize: number;
  readonly qrViewBoxSize: number;
  readonly qrSvgPath: string;
};

export function buildAssetQrStickerModel(
  asset: Pick<
    AssetListItem,
    | "asset_code"
    | "display_name"
    | "branch_name"
    | "branch_code"
    | "warehouse_code"
    | "serial_or_imei"
    | "sim_phone_number"
  >,
  options?: {
    origin?: string | null;
    branding?: Partial<OrgBrandingIdentity> | null;
  },
): AssetQrStickerModel {
  const identity = resolveBrandingIdentity(options?.branding);
  const cleanOrigin =
    typeof options?.origin === "string"
      ? options.origin.trim().replace(/\/+$/, "")
      : "";
  const relativePath = `/assets/${encodeURIComponent(asset.asset_code)}`;
  const scanUrl = cleanOrigin ? `${cleanOrigin}${relativePath}` : relativePath;

  const qr = encodeQrCodeMatrix(scanUrl);
  const quietZone = 2;
  const qrViewBoxSize = qr.size + quietZone * 2;
  const pathSegments: string[] = [];
  for (let r = 0; r < qr.size; r += 1) {
    for (let c = 0; c < qr.size; c += 1) {
      if (qr.modules[r][c]) {
        pathSegments.push(`M${c + quietZone} ${r + quietZone}h1v1h-1z`);
      }
    }
  }

  const identifierLine = asset.sim_phone_number
    ? `SIM: ${asset.sim_phone_number}`
    : asset.serial_or_imei
      ? `S/N: ${asset.serial_or_imei}`
      : null;

  return {
    brandLabel: `${identity.shortName} · ${identity.brandName}`,
    assetCode: asset.asset_code,
    displayName: asset.display_name,
    branchLabel: asset.branch_name || asset.branch_code || "Kho đơn vị",
    warehouseCode: asset.warehouse_code ?? null,
    identifierLine,
    scanUrl,
    qrSize: qr.size,
    qrViewBoxSize,
    qrSvgPath: pathSegments.join(""),
  };
}
