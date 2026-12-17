import type { BadgeTone } from "@/components/ui/badge";
import { hcmTodayIso } from "@/components/ui/vn-date-field";
import {
  BRANCH_ATTACHMENT_CATEGORIES,
  BRANCH_CODE_PATTERN,
  type BranchAttachmentCategory,
  type BranchKind,
  type BranchLeaderRoleKind,
  type BranchLeaseDetail,
  type BranchLifecycleGroup,
  type BranchLifecycleStatus,
  type BranchProfileDetail,
  type BranchWarehouseItem,
  type BranchWarehouseKind,
} from "@/lib/branches/branch-contract";

export type BranchDetailTabId =
  | "overview"
  | "organization"
  | "staff"
  | "projects"
  | "warehouses"
  | "finance"
  | "approvals"
  | "docs";

export type BranchTabDefinition = {
  readonly id: BranchDetailTabId;
  readonly label: string;
};

export const BRANCH_DETAIL_TABS: readonly BranchTabDefinition[] = [
  { id: "overview", label: "Tổng quan & Mặt bằng" },
  { id: "organization", label: "Tổ chức & Quản lý" },
  { id: "staff", label: "Nhân sự & Chấm công" },
  { id: "projects", label: "Dự án phụ trách" },
  { id: "warehouses", label: "Kho & Tài sản" },
  { id: "finance", label: "Tài chính & P&L" },
  { id: "approvals", label: "Đề xuất" },
  { id: "docs", label: "Tài liệu, Ảnh & Lịch sử" },
];

export function resolveBranchDetailTab(
  rawTab: string | null | undefined,
  canViewFullTabs: boolean,
): {
  tab: BranchDetailTabId;
  visibleTabs: readonly BranchTabDefinition[];
} {
  if (!canViewFullTabs) {
    return { tab: "overview", visibleTabs: [] };
  }
  const normalized = typeof rawTab === "string" ? rawTab.trim().toLowerCase() : "";
  const matched = BRANCH_DETAIL_TABS.find((entry) => entry.id === normalized);
  return {
    tab: matched ? matched.id : "overview",
    visibleTabs: BRANCH_DETAIL_TABS,
  };
}

export type BranchKindFilter = "ALL" | BranchKind;

export type BranchListFilterState = {
  q: string;
  branchKind: BranchKindFilter;
  lifecycleGroup: BranchLifecycleGroup;
};

export const EMPTY_BRANCH_LIST_FILTERS: BranchListFilterState = {
  q: "",
  branchKind: "ALL",
  lifecycleGroup: "ALL",
};

export function hasActiveBranchListFilters(f: BranchListFilterState): boolean {
  return (
    f.q.trim() !== "" ||
    f.branchKind !== "ALL" ||
    f.lifecycleGroup !== "ALL"
  );
}

export function buildBranchListUrl(filters: BranchListFilterState): string {
  const params = new URLSearchParams();
  params.set("q", filters.q.trim());
  params.set("lifecycle_group", filters.lifecycleGroup);
  params.set("branch_kind", filters.branchKind);
  return `/api/branches?${params.toString()}`;
}

export function branchKindBadgeMeta(kind: BranchKind): {
  label: string;
  tone: BadgeTone;
} {
  return kind === "HO"
    ? { label: "HO · Trụ sở chính", tone: "primary" }
    : { label: "Chi nhánh", tone: "info" };
}

export function branchLifecycleBadgeMeta(status: BranchLifecycleStatus): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case "ACTIVE":
      return { label: "Đang hoạt động", tone: "success" };
    case "PREPARING":
      return { label: "Đang chuẩn bị", tone: "warning" };
    case "PAUSED":
      return { label: "Tạm dừng", tone: "neutral" };
    case "CLOSED":
      return { label: "Đã đóng", tone: "danger" };
  }
}

export function branchLeaderRoleBadgeMeta(roleKind: BranchLeaderRoleKind): {
  label: string;
  tone: BadgeTone;
} {
  return roleKind === "MANAGER"
    ? { label: "Trưởng chi nhánh", tone: "primary" }
    : { label: "Thủ kho / Phó phụ trách", tone: "info" };
}

export function branchWarehouseKindBadgeMeta(kind: BranchWarehouseKind): {
  label: string;
  tone: BadgeTone;
} {
  switch (kind) {
    case "PHYSICAL":
      return { label: "Vật lý", tone: "info" };
    case "DIGITAL":
      return { label: "Tài sản số", tone: "primary" };
    case "MIXED":
      return { label: "Hỗn hợp", tone: "warning" };
  }
}

export function branchAttachmentCategoryLabel(category: BranchAttachmentCategory): string {
  switch (category) {
    case "EXTERIOR_PHOTO":
      return "Ảnh mặt tiền / Biển hiệu";
    case "INTERIOR_PHOTO":
      return "Ảnh không gian nội thất";
    case "LEASE_CONTRACT":
      return "Hợp đồng thuê mặt bằng";
    case "BUSINESS_LICENSE":
      return "Đăng ký kinh doanh / Địa điểm KD";
    case "FIRE_SAFETY":
      return "Hồ sơ PCCC & An toàn";
    case "HANDOVER_DOC":
      return "Biên bản bàn giao mặt bằng";
    case "INVOICE":
      return "Hóa đơn / Chứng từ";
    case "GENERAL":
      return "Tài liệu chung";
  }
}

export function resolveAllowedAttachmentCategories(
  canViewLease: boolean,
): readonly BranchAttachmentCategory[] {
  return canViewLease
    ? BRANCH_ATTACHMENT_CATEGORIES
    : BRANCH_ATTACHMENT_CATEGORIES.filter((cat) => cat !== "LEASE_CONTRACT");
}

export function branchTimelineEventMeta(eventKind: string): {
  label: string;
  tone: BadgeTone;
} {
  const upper = eventKind.toUpperCase();
  if (upper.includes("CREATED")) return { label: "Khởi tạo", tone: "success" };
  if (upper.includes("LEASE")) return { label: "Hợp đồng thuê", tone: "warning" };
  if (upper.includes("LEADER") || upper.includes("MANAGER")) {
    return { label: "Bổ nhiệm / Quản lý", tone: "primary" };
  }
  if (upper.includes("STAFF")) return { label: "Nhân sự", tone: "info" };
  if (upper.includes("WAREHOUSE")) return { label: "Kho trực thuộc", tone: "info" };
  if (upper.includes("PROJECT")) return { label: "Dự án liên kết", tone: "primary" };
  if (upper.includes("ATTACHMENT")) return { label: "Tài liệu / Ảnh", tone: "neutral" };
  if (upper.includes("NOTE")) return { label: "Ghi chú vận hành", tone: "warning" };
  return { label: "Cập nhật hồ sơ", tone: "neutral" };
}

export function formatBranchVnd(amount: number | null | undefined): string {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return "—";
  const rounded = Math.round(amount);
  const negative = rounded < 0;
  const grouped = String(Math.abs(rounded)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}${grouped} ₫`;
}

export function formatByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function parseIsoDateToUtcDayNumber(iso: string | null | undefined): number | null {
  if (typeof iso !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : null;
}

export function evaluateLeaseExpiryWarning(
  leaseEndDate: string | null | undefined,
  todayIso: string = hcmTodayIso(),
): {
  isWarning: boolean;
  daysRemaining: number | null;
  warningLabel: string | null;
} {
  const endDay = parseIsoDateToUtcDayNumber(leaseEndDate);
  const todayDay = parseIsoDateToUtcDayNumber(todayIso);
  if (endDay === null || todayDay === null) {
    return { isWarning: false, daysRemaining: null, warningLabel: null };
  }
  const diff = endDay - todayDay;
  if (diff < 0) {
    return {
      isWarning: true,
      daysRemaining: diff,
      warningLabel: `Đã quá hạn ${Math.abs(diff)} ngày`,
    };
  }
  if (diff <= 30) {
    return {
      isWarning: true,
      daysRemaining: diff,
      warningLabel: diff === 0 ? "Hết hạn hôm nay" : `Còn ${diff} ngày hết hạn`,
    };
  }
  return { isWarning: false, daysRemaining: diff, warningLabel: null };
}

export function createBranchIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "00000000-0000-4000-8000-000000000001";
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

export function extractBranchEnvelopeData<T>(payload: unknown): T | null {
  const rec = asRecord(payload);
  if (!rec || rec.ok !== true || !("data" in rec)) return null;
  return (rec.data as T) ?? null;
}

export type BranchApiFailure = {
  kind: "unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid" | "unavailable";
  isVersionConflict: boolean;
  code: string | null;
  message: string;
  rotateIdempotencyKey: boolean;
};

export function classifyBranchApiFailure(status: number, payload: unknown): BranchApiFailure {
  const rec = asRecord(payload);
  const errObj = asRecord(rec?.error);
  const rawCode =
    typeof errObj?.code === "string"
      ? errObj.code
      : typeof rec?.code === "string"
        ? rec.code
        : null;
  const serverMessage =
    typeof errObj?.message === "string" && errObj.message.trim() !== ""
      ? errObj.message.trim()
      : typeof rec?.message === "string" && rec.message.trim() !== ""
        ? rec.message.trim()
        : null;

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
      message: serverMessage ?? "Bạn không có quyền thực hiện thao tác này.",
      rotateIdempotencyKey: true,
    };
  }
  if (status === 404) {
    return {
      kind: "not_found",
      isVersionConflict: false,
      code: rawCode,
      message: serverMessage ?? "Không tìm thấy chi nhánh hoặc dữ liệu liên quan.",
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
          ? "Dữ liệu chi nhánh vừa được cập nhật ở nơi khác. Vui lòng tải lại dữ liệu mới nhất."
          : "Dữ liệu bị trùng hoặc xung đột nghiệp vụ. Vui lòng kiểm tra lại."),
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
    message: serverMessage ?? "Hệ thống tạm thời gián đoạn. Vui lòng thử lại.",
    rotateIdempotencyKey: false,
  };
}

// ---------------------------------------------------------------------------
// Form Drafts & Payload Builders
// ---------------------------------------------------------------------------

export type CreateBranchFormDraft = {
  branchCode: string;
  displayName: string;
  branchKind: BranchKind;
  lifecycleStatus: BranchLifecycleStatus;
  provinceId: string;
  address: string;
  phone: string;
  email: string;
  latitude: string;
  longitude: string;
  geofenceRadiusMeters: string;
  openedOn: string;
  operationalNotes: string;
};

export const INITIAL_CREATE_BRANCH_DRAFT: CreateBranchFormDraft = {
  branchCode: "",
  displayName: "",
  branchKind: "BRANCH",
  lifecycleStatus: "ACTIVE",
  provinceId: "",
  address: "",
  phone: "",
  email: "",
  latitude: "",
  longitude: "",
  geofenceRadiusMeters: "200",
  openedOn: "",
  operationalNotes: "",
};

function parseOptionalCoordinates(
  rawLat: string,
  rawLng: string,
): { ok: true; latitude: number | null; longitude: number | null } | { ok: false; message: string } {
  const latTrim = rawLat.trim();
  const lngTrim = rawLng.trim();
  if (latTrim === "" && lngTrim === "") {
    return { ok: true, latitude: null, longitude: null };
  }
  if (latTrim === "" || lngTrim === "") {
    return { ok: false, message: "Vui lòng nhập đồng thời cả Vĩ độ và Kinh độ GPS (hoặc để trống cả hai)." };
  }
  const lat = Number(latTrim);
  const lng = Number(lngTrim);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
    return { ok: false, message: "Vĩ độ (Latitude) phải nằm trong khoảng -90 đến 90." };
  }
  if (!Number.isFinite(lng) || lng < -180 || lng > 180) {
    return { ok: false, message: "Kinh độ (Longitude) phải nằm trong khoảng -180 đến 180." };
  }
  return { ok: true, latitude: Number(lat.toFixed(7)), longitude: Number(lng.toFixed(7)) };
}

function parseRadiusMeters(rawRadius: string): { ok: true; radius: number } | { ok: false; message: string } {
  const trimmed = rawRadius.trim() || "200";
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, message: "Bán kính chấm công phải là số nguyên từ 50 đến 2.000 mét." };
  }
  const radius = Number(trimmed);
  if (!Number.isSafeInteger(radius) || radius < 50 || radius > 2000) {
    return { ok: false, message: "Bán kính chấm công phải từ 50 đến 2.000 mét." };
  }
  return { ok: true, radius };
}

export function buildCreateBranchPayload(draft: CreateBranchFormDraft):
  | {
      ok: true;
      body: {
        branch_code: string;
        display_name: string;
        branch_kind: BranchKind;
        lifecycle_status: BranchLifecycleStatus;
        address: string;
        province_id: string | null;
        phone: string;
        email: string;
        latitude: number | null;
        longitude: number | null;
        geofence_radius_meters: number;
        opened_on: string | null;
        operational_notes: string;
      };
    }
  | { ok: false; message: string } {
  const isHo = draft.branchKind === "HO";
  const branchCode = isHo ? "HO" : draft.branchCode.trim().toUpperCase();
  const lifecycleStatus: BranchLifecycleStatus = isHo ? "ACTIVE" : draft.lifecycleStatus;
  if (!BRANCH_CODE_PATTERN.test(branchCode)) {
    return {
      ok: false,
      message: "Mã chi nhánh chỉ gồm chữ in hoa, số và . _ : - (tối đa 64 ký tự).",
    };
  }
  const displayName = draft.displayName.trim();
  if (displayName === "") {
    return { ok: false, message: "Vui lòng nhập tên chi nhánh / đơn vị." };
  }
  const coords = parseOptionalCoordinates(draft.latitude, draft.longitude);
  if (!coords.ok) return coords;
  const radius = parseRadiusMeters(draft.geofenceRadiusMeters);
  if (!radius.ok) return radius;

  return {
    ok: true,
    body: {
      branch_code: branchCode,
      display_name: displayName,
      branch_kind: draft.branchKind,
      lifecycle_status: lifecycleStatus,
      address: draft.address.trim(),
      province_id: draft.provinceId || null,
      phone: draft.phone.trim(),
      email: draft.email.trim(),
      latitude: coords.latitude,
      longitude: coords.longitude,
      geofence_radius_meters: radius.radius,
      opened_on: draft.openedOn.trim() || null,
      operational_notes: draft.operationalNotes.trim(),
    },
  };
}

export type EditBranchMasterDraft = {
  branchCode: string;
  displayName: string;
  lifecycleStatus: BranchLifecycleStatus;
  provinceId: string;
  address: string;
  phone: string;
  email: string;
  latitude: string;
  longitude: string;
  geofenceRadiusMeters: string;
  openedOn: string;
  closedOn: string;
  operationalNotes: string;
};

export function profileToEditMasterDraft(profile: BranchProfileDetail): EditBranchMasterDraft {
  return {
    branchCode: profile.branch_code,
    displayName: profile.display_name,
    lifecycleStatus: profile.lifecycle_status,
    provinceId: profile.province_id ?? "",
    address: profile.address,
    phone: profile.phone,
    email: profile.email,
    latitude: profile.latitude !== null ? String(profile.latitude) : "",
    longitude: profile.longitude !== null ? String(profile.longitude) : "",
    geofenceRadiusMeters: String(profile.geofence_radius_meters),
    openedOn: profile.opened_on ?? "",
    closedOn: profile.closed_on ?? "",
    operationalNotes: profile.operational_notes,
  };
}

export function buildPatchBranchMasterPayload(
  draft: EditBranchMasterDraft,
  expectedVersion: number,
  options?: {
    branchKind?: BranchKind;
    hadExistingCoordinates?: boolean;
  },
):
  | {
      ok: true;
      body: {
        branch_code: string;
        display_name: string;
        lifecycle_status: BranchLifecycleStatus;
        address: string;
        province_id: string | null;
        phone: string;
        email: string;
        latitude: number | null;
        longitude: number | null;
        geofence_radius_meters: number;
        opened_on: string | null;
        closed_on: string | null;
        operational_notes: string;
        expected_version: number;
      };
    }
  | { ok: false; message: string } {
  const isHo = options?.branchKind === "HO";
  const branchCode = isHo ? "HO" : draft.branchCode.trim().toUpperCase();
  const lifecycleStatus: BranchLifecycleStatus = isHo ? "ACTIVE" : draft.lifecycleStatus;
  if (!BRANCH_CODE_PATTERN.test(branchCode)) {
    return {
      ok: false,
      message: "Mã chi nhánh chỉ gồm chữ in hoa, số và . _ : - (tối đa 64 ký tự).",
    };
  }
  const displayName = draft.displayName.trim();
  if (displayName === "") {
    return { ok: false, message: "Vui lòng nhập tên chi nhánh / đơn vị." };
  }
  const coords = parseOptionalCoordinates(draft.latitude, draft.longitude);
  if (!coords.ok) return coords;
  if (
    isHo &&
    options?.hadExistingCoordinates === true &&
    (coords.latitude === null || coords.longitude === null)
  ) {
    return {
      ok: false,
      message:
        "Trụ sở chính (HO) đã cấu hình GPS chấm công, chỉ được cập nhật sang tọa độ mới, không được xóa trắng.",
    };
  }
  const radius = parseRadiusMeters(draft.geofenceRadiusMeters);
  if (!radius.ok) return radius;

  return {
    ok: true,
    body: {
      branch_code: branchCode,
      display_name: displayName,
      lifecycle_status: lifecycleStatus,
      address: draft.address.trim(),
      province_id: draft.provinceId || null,
      phone: draft.phone.trim(),
      email: draft.email.trim(),
      latitude: coords.latitude,
      longitude: coords.longitude,
      geofence_radius_meters: radius.radius,
      opened_on: draft.openedOn.trim() || null,
      closed_on: draft.closedOn.trim() || null,
      operational_notes: draft.operationalNotes.trim(),
      expected_version: expectedVersion,
    },
  };
}

export type EditLeaseFormDraft = {
  landlordName: string;
  landlordPhone: string;
  areaSqm: string;
  monthlyRentVnd: string;
  depositVnd: string;
  startDate: string;
  endDate: string;
  paymentDay: string;
};

export function leaseToEditDraft(lease: BranchLeaseDetail | null): EditLeaseFormDraft {
  return {
    landlordName: lease?.landlord_name ?? "",
    landlordPhone: lease?.landlord_phone ?? "",
    areaSqm: lease?.area_sqm !== null && lease?.area_sqm !== undefined ? String(lease.area_sqm) : "",
    monthlyRentVnd:
      lease?.monthly_rent_vnd !== null && lease?.monthly_rent_vnd !== undefined
        ? String(lease.monthly_rent_vnd)
        : "",
    depositVnd:
      lease?.deposit_vnd !== null && lease?.deposit_vnd !== undefined
        ? String(lease.deposit_vnd)
        : "",
    startDate: lease?.start_date ?? "",
    endDate: lease?.end_date ?? "",
    paymentDay:
      lease?.payment_day !== null && lease?.payment_day !== undefined
        ? String(lease.payment_day)
        : "",
  };
}

export function buildPatchLeasePayload(
  draft: EditLeaseFormDraft,
  expectedVersion: number,
):
  | {
      ok: true;
      body: {
        landlord_name: string | null;
        landlord_phone: string | null;
        area_sqm: number | null;
        monthly_rent_vnd: number | null;
        deposit_vnd: number | null;
        start_date: string | null;
        end_date: string | null;
        payment_day: number | null;
        expected_version: number;
      };
    }
  | { ok: false; message: string } {
  const parseNonNegNumber = (raw: string, label: string, integerOnly: boolean) => {
    const cleaned = raw.replace(/[.,\s]/g, "").trim();
    if (raw.trim() === "") return { ok: true as const, value: null };
    const target = integerOnly ? cleaned : raw.trim();
    const num = Number(target);
    if (!Number.isFinite(num) || num < 0 || (integerOnly && !Number.isSafeInteger(num))) {
      return { ok: false as const, message: `${label} không hợp lệ.` };
    }
    return { ok: true as const, value: num };
  };

  const area = parseNonNegNumber(draft.areaSqm, "Diện tích mặt bằng (m²)", false);
  if (!area.ok) return area;
  const rent = parseNonNegNumber(draft.monthlyRentVnd, "Giá thuê hàng tháng (VNĐ)", true);
  if (!rent.ok) return rent;
  const deposit = parseNonNegNumber(draft.depositVnd, "Tiền đặt cọc (VNĐ)", true);
  if (!deposit.ok) return deposit;

  let paymentDay: number | null = null;
  if (draft.paymentDay.trim() !== "") {
    if (!/^\d+$/.test(draft.paymentDay.trim())) {
      return { ok: false, message: "Ngày thanh toán hàng tháng phải từ 1 đến 31." };
    }
    const day = Number(draft.paymentDay.trim());
    if (day < 1 || day > 31) {
      return { ok: false, message: "Ngày thanh toán hàng tháng phải từ 1 đến 31." };
    }
    paymentDay = day;
  }

  const startDate = draft.startDate.trim() || null;
  const endDate = draft.endDate.trim() || null;
  if (startDate && endDate && endDate < startDate) {
    return { ok: false, message: "Ngày kết thúc HĐ thuê không được trước ngày bắt đầu." };
  }

  return {
    ok: true,
    body: {
      landlord_name: draft.landlordName.trim() || null,
      landlord_phone: draft.landlordPhone.trim() || null,
      area_sqm: area.value,
      monthly_rent_vnd: rent.value,
      deposit_vnd: deposit.value,
      start_date: startDate,
      end_date: endDate,
      payment_day: paymentDay,
      expected_version: expectedVersion,
    },
  };
}

export type WarehouseFormDraft = {
  warehouseCode: string;
  displayName: string;
  warehouseKind: BranchWarehouseKind;
  custodianAppUserId: string;
  addressOrLocation: string;
  notes: string;
  active: boolean;
};

export const INITIAL_WAREHOUSE_DRAFT: WarehouseFormDraft = {
  warehouseCode: "",
  displayName: "",
  warehouseKind: "PHYSICAL",
  custodianAppUserId: "",
  addressOrLocation: "",
  notes: "",
  active: true,
};

export function warehouseToEditDraft(w: BranchWarehouseItem): WarehouseFormDraft {
  return {
    warehouseCode: w.warehouse_code,
    displayName: w.display_name,
    warehouseKind: w.warehouse_kind,
    custodianAppUserId: w.custodian_app_user_id ?? "",
    addressOrLocation: w.address_or_location,
    notes: w.notes,
    active: w.active,
  };
}
