import type { BadgeTone } from "@/components/ui/badge";
import {
  PROJECT_HUB_ADDRESS_MAX_LENGTH,
  PROJECT_HUB_DEFAULT_LIMIT,
  PROJECT_HUB_DEFAULT_RADIUS_METERS,
  PROJECT_HUB_DEFAULT_TIMELINE_LIMIT,
  PROJECT_HUB_MAX_RADIUS_METERS,
  PROJECT_HUB_MIN_RADIUS_METERS,
  PROJECT_HUB_NOTES_MAX_LENGTH,
  PROJECT_HUB_PROJECT_ID_PATTERN,
  PROJECT_HUB_REASON_MAX_LENGTH,
  PROJECT_HUB_TEXT_MAX_LENGTH,
  PROJECT_HUB_ERROR_CODES,
  projectHubErrorMessage,
  type CreateProjectHubBody,
  type GrantTeamScopeBody,
  type ProjectHubCatalogIndustrialPark,
  type ProjectHubErrorCode,
  type ProjectHubLifecycleGroup,
  type ProjectHubLifecycleStatus,
  type ProjectHubOrganizationTeamScope,
  type ProjectHubPayrollCycleStatus,
  type ProjectHubPayrollSchedule,
  type ProjectHubPermissions,
  type ProjectHubPriorityLevel,
  type ProjectHubProfile,
  type ProjectHubProfilePatch,
  type ProjectHubRehirePolicy,
  type ProjectHubTimelineEventKind,
  type UpdateProjectLocationBody,
  type UpdateProjectPayrollScheduleBody,
} from "@/lib/project-hub/project-hub-contract";
import {
  PROJECT_MEDIA_ERROR_CODES,
  projectMediaErrorMessage,
  type ProjectMediaErrorCode,
} from "@/lib/project-hub/project-hub-media-contract";

export const PROJECT_HUB_PAGE_SIZE = 25;
export const PROJECT_HUB_TIMELINE_PAGE_SIZE = PROJECT_HUB_DEFAULT_TIMELINE_LIMIT;

export type ProjectHubDetailTabId =
  | "overview"
  | "media"
  | "organization"
  | "workforce"
  | "recruitment"
  | "finance"
  | "history";

export type ProjectHubTabDefinition = {
  readonly id: ProjectHubDetailTabId;
  readonly label: string;
  readonly requiresFinancePermission?: boolean;
};

/**
 * Extensible detail tab registry — future phases (e.g. Gói 2 Point tab) can
 * register an additional entry here without touching the tab-bar shell.
 */
export const PROJECT_HUB_DETAIL_TABS: readonly ProjectHubTabDefinition[] = [
  { id: "overview", label: "Tổng quan" },
  { id: "media", label: "Thư viện ảnh" },
  { id: "organization", label: "Tổ chức & Phân công" },
  { id: "workforce", label: "Nhân sự" },
  { id: "recruitment", label: "Tuyển dụng & CRM" },
  { id: "finance", label: "Tài chính", requiresFinancePermission: true },
  { id: "history", label: "Lịch sử" },
];

export function resolveVisibleProjectHubTabs(
  canViewFinanceSummary: boolean,
): readonly ProjectHubTabDefinition[] {
  return PROJECT_HUB_DETAIL_TABS.filter(
    (tab) => !tab.requiresFinancePermission || canViewFinanceSummary === true,
  );
}

export function resolveProjectHubDetailTab(
  rawTab: string | null | undefined,
  canViewFinanceSummary: boolean,
): {
  tab: ProjectHubDetailTabId;
  visibleTabs: readonly ProjectHubTabDefinition[];
  redirectedFromFinance: boolean;
} {
  const visibleTabs = resolveVisibleProjectHubTabs(canViewFinanceSummary);
  const normalized = typeof rawTab === "string" ? rawTab.trim().toLowerCase() : "";
  if (normalized === "finance" && !canViewFinanceSummary) {
    return { tab: "overview", visibleTabs, redirectedFromFinance: true };
  }
  const matched = visibleTabs.find((entry) => entry.id === normalized);
  return {
    tab: matched ? matched.id : "overview",
    visibleTabs,
    redirectedFromFinance: false,
  };
}

export type ProjectHubListFilterState = {
  search: string;
  lifecycleGroup: ProjectHubLifecycleGroup;
  priorityLevel: "" | ProjectHubPriorityLevel;
  provinceId: string;
  industrialParkId: string;
  managerRecruiterId: string;
  missingGpsOnly: boolean;
  onlyMyProjects: boolean;
  page: number;
};

export const EMPTY_PROJECT_HUB_FILTERS: ProjectHubListFilterState = {
  search: "",
  lifecycleGroup: "ALL",
  priorityLevel: "",
  provinceId: "",
  industrialParkId: "",
  managerRecruiterId: "",
  missingGpsOnly: false,
  onlyMyProjects: false,
  page: 1,
};

export function hasActiveProjectHubFilters(f: ProjectHubListFilterState): boolean {
  return (
    f.search.trim() !== "" ||
    f.lifecycleGroup !== "ALL" ||
    f.priorityLevel !== "" ||
    f.provinceId !== "" ||
    f.industrialParkId !== "" ||
    f.managerRecruiterId !== "" ||
    f.missingGpsOnly ||
    f.onlyMyProjects
  );
}

export function buildProjectHubListUrl(
  filters: ProjectHubListFilterState,
  pageSize = PROJECT_HUB_PAGE_SIZE,
): string {
  const params = new URLSearchParams();
  const limit = Math.min(100, Math.max(1, pageSize || PROJECT_HUB_DEFAULT_LIMIT));
  const offset = Math.max(0, (Math.max(1, filters.page) - 1) * limit);
  const trimmedSearch = filters.search.trim();
  if (trimmedSearch !== "") params.set("search", trimmedSearch);
  if (filters.lifecycleGroup !== "ALL") params.set("lifecycle_group", filters.lifecycleGroup);
  if (filters.priorityLevel !== "") params.set("priority_level", filters.priorityLevel);
  if (filters.provinceId !== "") params.set("province_id", filters.provinceId);
  if (filters.industrialParkId !== "") params.set("industrial_park_id", filters.industrialParkId);
  if (filters.managerRecruiterId !== "") {
    params.set("manager_recruiter_id", filters.managerRecruiterId);
  }
  if (filters.missingGpsOnly) params.set("missing_gps_only", "true");
  if (filters.onlyMyProjects) params.set("only_my_projects", "true");
  params.set("limit", String(limit));
  params.set("offset", String(offset));
  return `/api/projects?${params.toString()}`;
}

export function filterIndustrialParksByProvince(
  parks: readonly ProjectHubCatalogIndustrialPark[],
  provinceId: string,
  options: { activeOnly?: boolean } = {},
): ProjectHubCatalogIndustrialPark[] {
  return parks.filter((park) => {
    if (options.activeOnly && !park.active) return false;
    if (provinceId && park.province_id !== provinceId) return false;
    return true;
  });
}

export function lifecycleStatusBadgeMeta(status: ProjectHubLifecycleStatus): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case "ACTIVE":
      return { label: "Đang hoạt động", tone: "success" };
    case "PREPARING":
      return { label: "Sắp triển khai", tone: "warning" };
    case "PAUSED":
      return { label: "Tạm ngưng", tone: "neutral" };
    case "CLOSED":
      return { label: "Đã đóng", tone: "danger" };
  }
}

export function priorityLevelBadgeMeta(priority: ProjectHubPriorityLevel): {
  label: string;
  tone: BadgeTone;
} {
  switch (priority) {
    case "URGENT":
      return { label: "Khẩn cấp", tone: "danger" };
    case "HIGH":
      return { label: "Ưu tiên cao", tone: "warning" };
    case "NORMAL":
      return { label: "Bình thường", tone: "neutral" };
  }
}

export function rehirePolicyBadgeMeta(
  policy: ProjectHubRehirePolicy,
  cooldownDays: number | null,
): { label: string; tone: BadgeTone; detail: string } {
  switch (policy) {
    case "ALLOWED":
      return {
        label: "Cho phép tuyển lại",
        tone: "success",
        detail: "Nhận lại lao động từng làm việc tại khách hàng này.",
      };
    case "AFTER_COOLDOWN":
      return {
        label: `Chờ ${cooldownDays ?? "?"} ngày`,
        tone: "warning",
        detail: `Chỉ tuyển lại sau ít nhất ${cooldownDays ?? "?"} ngày kể từ ngày nghỉ gần nhất.`,
      };
    case "NOT_ALLOWED":
      return {
        label: "Không nhận lại",
        tone: "danger",
        detail: "Khách hàng không tiếp nhận lại lao động đã từng nghỉ/nghỉ việc trước đây.",
      };
  }
}

export function timelineEventKindMeta(kind: ProjectHubTimelineEventKind): {
  label: string;
  tone: BadgeTone;
} {
  switch (kind) {
    case "PROJECT_REVISION":
      return { label: "Cập nhật hồ sơ", tone: "primary" };
    case "TEAM_SCOPE_GRANTED":
      return { label: "Gán tổ đội", tone: "success" };
    case "TEAM_SCOPE_REVOKED":
      return { label: "Thu hồi tổ đội", tone: "warning" };
    case "ACCOUNTANT_ASSIGNED":
      return { label: "Gán kế toán", tone: "info" };
    case "ACCOUNTANT_ENDED":
      return { label: "Kết thúc kế toán", tone: "neutral" };
  }
}

export function formatVndAmountText(raw: string | null | undefined): string {
  if (typeof raw !== "string" || raw.trim() === "") return "0 ₫";
  const trimmed = raw.trim();
  if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return trimmed;
  const negative = trimmed.startsWith("-");
  const unsigned = negative ? trimmed.slice(1) : trimmed;
  const [intPart] = unsigned.split(".");
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `${negative ? "-" : ""}${grouped} ₫`;
}

export function resolveTeamPairExpectedVersion(
  teamScopes: readonly ProjectHubOrganizationTeamScope[],
  teamId: string,
): number {
  let maxVersion = 0;
  for (const scope of teamScopes) {
    if (scope.team_id === teamId && scope.version > maxVersion) {
      maxVersion = scope.version;
    }
  }
  return maxVersion;
}

export function createClientIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "00000000-0000-4000-8000-000000000001";
}

export type ProjectHubApiFailure = {
  kind: "unauthenticated" | "forbidden" | "not_found" | "conflict" | "invalid" | "unavailable";
  isVersionConflict: boolean;
  code: string | null;
  message: string;
  rotateIdempotencyKey: boolean;
};

const KNOWN_ERROR_CODE_SET = new Set<string>(PROJECT_HUB_ERROR_CODES);
const KNOWN_MEDIA_ERROR_CODE_SET = new Set<string>(PROJECT_MEDIA_ERROR_CODES);

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

export function extractProjectHubEnvelopeData<T>(
  payload: unknown,
  projector: (raw: unknown) => T | null,
): T | null {
  const rec = asRecord(payload);
  if (!rec || rec.ok !== true || !("data" in rec)) return null;
  return projector(rec.data);
}

export function classifyProjectHubApiFailure(
  status: number,
  payload: unknown,
): ProjectHubApiFailure {
  const rec = asRecord(payload);
  const rawCode = typeof rec?.code === "string" ? rec.code : null;
  const serverMessage =
    typeof rec?.message === "string" && rec.message.trim() !== "" ? rec.message.trim() : null;
  const knownMessage = rawCode
    ? KNOWN_ERROR_CODE_SET.has(rawCode)
      ? projectHubErrorMessage(rawCode as ProjectHubErrorCode)
      : KNOWN_MEDIA_ERROR_CODE_SET.has(rawCode)
        ? projectMediaErrorMessage(rawCode as ProjectMediaErrorCode)
        : null
    : null;

  if (status === 401 || rawCode === "UNAUTHENTICATED") {
    return {
      kind: "unauthenticated",
      isVersionConflict: false,
      code: rawCode ?? "UNAUTHENTICATED",
      message: knownMessage ?? serverMessage ?? "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
      rotateIdempotencyKey: false,
    };
  }
  if (status === 403) {
    return {
      kind: "forbidden",
      isVersionConflict: false,
      code: rawCode,
      message: knownMessage ?? serverMessage ?? "Bạn không có quyền thực hiện thao tác này.",
      rotateIdempotencyKey: true,
    };
  }
  if (status === 404) {
    return {
      kind: "not_found",
      isVersionConflict: false,
      code: rawCode,
      message: knownMessage ?? serverMessage ?? "Không tìm thấy dự án hoặc dữ liệu liên quan.",
      rotateIdempotencyKey: true,
    };
  }
  if (status === 409 || rawCode === "VERSION_CONFLICT" || rawCode === "PROJECT_CONFLICT") {
    const isVersionConflict =
      rawCode === "VERSION_CONFLICT" ||
      rawCode === "PROJECT_CONFLICT" ||
      rawCode === "PROJECT_TEAM_MAPPING_CONFLICT";
    return {
      kind: "conflict",
      isVersionConflict,
      code: rawCode ?? "VERSION_CONFLICT",
      message:
        knownMessage ??
        serverMessage ??
        "Dữ liệu dự án đã được cập nhật ở nơi khác. Vui lòng tải lại trang rồi thử lại.",
      rotateIdempotencyKey: true,
    };
  }
  if (status === 400 || status === 422) {
    return {
      kind: "invalid",
      isVersionConflict: false,
      code: rawCode,
      message: knownMessage ?? serverMessage ?? "Thông tin gửi lên chưa hợp lệ.",
      rotateIdempotencyKey: rawCode === "IDEMPOTENCY_CONFLICT" || rawCode === "IDEMPOTENCY_KEY_MISMATCH",
    };
  }
  return {
    kind: "unavailable",
    isVersionConflict: false,
    code: rawCode,
    message: knownMessage ?? serverMessage ?? "Hệ thống tạm thời gián đoạn. Vui lòng thử lại.",
    rotateIdempotencyKey: false,
  };
}

export type CreateProjectFormDraft = {
  projectId: string;
  displayName: string;
  lifecycleStatus: ProjectHubLifecycleStatus;
  priorityLevel: ProjectHubPriorityLevel;
  customerName: string;
  manufacturingIndustry: string;
  defaultProvinceId: string;
  defaultIndustrialParkId: string;
  rehirePolicy: ProjectHubRehirePolicy;
  rehireCooldownDays: string;
  operationalNotes: string;
  reason: string;
};

export const INITIAL_CREATE_PROJECT_DRAFT: CreateProjectFormDraft = {
  projectId: "",
  displayName: "",
  lifecycleStatus: "ACTIVE",
  priorityLevel: "NORMAL",
  customerName: "",
  manufacturingIndustry: "",
  defaultProvinceId: "",
  defaultIndustrialParkId: "",
  rehirePolicy: "ALLOWED",
  rehireCooldownDays: "",
  operationalNotes: "",
  reason: "",
};

function validateCooldownInput(
  policy: ProjectHubRehirePolicy,
  rawDays: string,
): { ok: true; days: number | null } | { ok: false; message: string } {
  if (policy !== "AFTER_COOLDOWN") return { ok: true, days: null };
  const trimmed = rawDays.trim();
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, message: "Vui lòng nhập số ngày chờ tuyển lại từ 1 đến 3650." };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 3650) {
    return { ok: false, message: "Số ngày chờ tuyển lại phải từ 1 đến 3650 ngày." };
  }
  return { ok: true, days: parsed };
}

function validateReasonInput(rawReason: string): { ok: true; reason: string } | { ok: false; message: string } {
  const trimmed = rawReason.trim();
  if (trimmed === "") return { ok: false, message: "Vui lòng nhập lý do thao tác." };
  if (trimmed.length > PROJECT_HUB_REASON_MAX_LENGTH) {
    return { ok: false, message: `Lý do tối đa ${PROJECT_HUB_REASON_MAX_LENGTH} ký tự.` };
  }
  return { ok: true, reason: trimmed };
}

export function buildCreateProjectPayload(
  draft: CreateProjectFormDraft,
  idempotencyKey: string,
): { ok: true; body: CreateProjectHubBody } | { ok: false; message: string } {
  const projectId = draft.projectId.trim();
  if (!PROJECT_HUB_PROJECT_ID_PATTERN.test(projectId)) {
    return {
      ok: false,
      message: "Mã dự án chỉ gồm chữ, số và ký tự . _ : - (tối đa 128 ký tự).",
    };
  }
  const displayName = draft.displayName.trim();
  if (displayName === "" || displayName.length > PROJECT_HUB_TEXT_MAX_LENGTH) {
    return { ok: false, message: `Tên dự án bắt buộc (tối đa ${PROJECT_HUB_TEXT_MAX_LENGTH} ký tự).` };
  }
  const cooldown = validateCooldownInput(draft.rehirePolicy, draft.rehireCooldownDays);
  if (!cooldown.ok) return cooldown;
  const reason = validateReasonInput(draft.reason);
  if (!reason.ok) return reason;

  if (draft.operationalNotes.trim().length > PROJECT_HUB_NOTES_MAX_LENGTH) {
    return { ok: false, message: `Ghi chú vận hành tối đa ${PROJECT_HUB_NOTES_MAX_LENGTH} ký tự.` };
  }

  return {
    ok: true,
    body: {
      project_id: projectId,
      display_name: displayName,
      lifecycle_status: draft.lifecycleStatus,
      priority_level: draft.priorityLevel,
      customer_name: draft.customerName.trim() || null,
      manufacturing_industry: draft.manufacturingIndustry.trim() || null,
      default_province_id: draft.defaultProvinceId || null,
      default_industrial_park_id: draft.defaultIndustrialParkId || null,
      rehire_policy: draft.rehirePolicy,
      rehire_cooldown_days: cooldown.days,
      operational_notes: draft.operationalNotes.trim() || null,
      reason: reason.reason,
      idempotency_key: idempotencyKey,
    },
  };
}

export type EditProfileFormDraft = Omit<CreateProjectFormDraft, "projectId">;

export function profileToEditDraft(profile: ProjectHubProfile): EditProfileFormDraft {
  return {
    displayName: profile.display_name,
    lifecycleStatus: profile.lifecycle_status,
    priorityLevel: profile.priority_level,
    customerName: profile.customer_name ?? "",
    manufacturingIndustry: profile.manufacturing_industry ?? "",
    defaultProvinceId: profile.default_province_id ?? "",
    defaultIndustrialParkId: profile.default_industrial_park_id ?? "",
    rehirePolicy: profile.rehire_policy,
    rehireCooldownDays:
      profile.rehire_cooldown_days !== null ? String(profile.rehire_cooldown_days) : "",
    operationalNotes: profile.operational_notes ?? "",
    reason: "",
  };
}

export function buildUpdateProfilePayload(
  profile: ProjectHubProfile,
  draft: EditProfileFormDraft,
  idempotencyKey: string,
):
  | {
      ok: true;
      body: {
        expected_version: number;
        patch: ProjectHubProfilePatch;
        reason: string;
        idempotency_key: string;
      };
    }
  | { ok: false; message: string } {
  const displayName = draft.displayName.trim();
  if (displayName === "" || displayName.length > PROJECT_HUB_TEXT_MAX_LENGTH) {
    return { ok: false, message: `Tên dự án bắt buộc (tối đa ${PROJECT_HUB_TEXT_MAX_LENGTH} ký tự).` };
  }
  const cooldown = validateCooldownInput(draft.rehirePolicy, draft.rehireCooldownDays);
  if (!cooldown.ok) return cooldown;
  const reason = validateReasonInput(draft.reason);
  if (!reason.ok) return reason;

  if (draft.operationalNotes.trim().length > PROJECT_HUB_NOTES_MAX_LENGTH) {
    return { ok: false, message: `Ghi chú vận hành tối đa ${PROJECT_HUB_NOTES_MAX_LENGTH} ký tự.` };
  }

  const patch: ProjectHubProfilePatch = {};
  if (displayName !== profile.display_name) patch.display_name = displayName;
  if (draft.lifecycleStatus !== profile.lifecycle_status) patch.lifecycle_status = draft.lifecycleStatus;
  if (draft.priorityLevel !== profile.priority_level) patch.priority_level = draft.priorityLevel;

  const nextCustomer = draft.customerName.trim() || null;
  if (nextCustomer !== profile.customer_name) patch.customer_name = nextCustomer;

  const nextIndustry = draft.manufacturingIndustry.trim() || null;
  if (nextIndustry !== profile.manufacturing_industry) patch.manufacturing_industry = nextIndustry;

  const nextProvince = draft.defaultProvinceId || null;
  if (nextProvince !== profile.default_province_id) patch.default_province_id = nextProvince;

  const nextPark = draft.defaultIndustrialParkId || null;
  if (nextPark !== profile.default_industrial_park_id) {
    patch.default_industrial_park_id = nextPark;
  }

  if (draft.rehirePolicy !== profile.rehire_policy) {
    patch.rehire_policy = draft.rehirePolicy;
  }
  if (cooldown.days !== profile.rehire_cooldown_days) {
    patch.rehire_cooldown_days = cooldown.days;
  }
  if ("rehire_policy" in patch && !("rehire_cooldown_days" in patch)) {
    patch.rehire_cooldown_days = cooldown.days;
  }

  const nextNotes = draft.operationalNotes.trim() || null;
  if (nextNotes !== profile.operational_notes) patch.operational_notes = nextNotes;

  if (Object.keys(patch).length === 0) {
    return { ok: false, message: "Hồ sơ dự án chưa có thay đổi nào cần lưu." };
  }

  return {
    ok: true,
    body: {
      expected_version: profile.version,
      patch,
      reason: reason.reason,
      idempotency_key: idempotencyKey,
    },
  };
}

export type LocationFormDraft = {
  address: string;
  latitude: string;
  longitude: string;
  radiusMeters: string;
  reason: string;
};

export function buildUpdateLocationPayload(
  input: {
    expectedVersion: number;
    draft: LocationFormDraft;
    clear: boolean;
    idempotencyKey: string;
  },
): { ok: true; body: UpdateProjectLocationBody } | { ok: false; message: string } {
  const reason = validateReasonInput(input.draft.reason);
  if (!reason.ok) return reason;

  if (input.clear) {
    return {
      ok: true,
      body: {
        expected_version: input.expectedVersion,
        address: null,
        latitude: null,
        longitude: null,
        radius_meters: PROJECT_HUB_DEFAULT_RADIUS_METERS,
        clear: true,
        reason: reason.reason,
        idempotency_key: input.idempotencyKey,
      },
    };
  }

  const rawLat = input.draft.latitude.trim();
  const rawLng = input.draft.longitude.trim();
  if (rawLat === "" || rawLng === "") {
    return { ok: false, message: "Vui lòng nhập đầy đủ vĩ độ và kinh độ." };
  }
  const latitude = Number(rawLat);
  const longitude = Number(rawLng);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    return { ok: false, message: "Vĩ độ phải nằm trong khoảng -90 đến 90." };
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return { ok: false, message: "Kinh độ phải nằm trong khoảng -180 đến 180." };
  }

  const rawAddress = input.draft.address.trim();
  if (rawAddress.length > PROJECT_HUB_ADDRESS_MAX_LENGTH) {
    return { ok: false, message: `Địa chỉ tối đa ${PROJECT_HUB_ADDRESS_MAX_LENGTH} ký tự.` };
  }

  const rawRadius = input.draft.radiusMeters.trim() || String(PROJECT_HUB_DEFAULT_RADIUS_METERS);
  if (!/^\d+$/.test(rawRadius)) {
    return {
      ok: false,
      message: `Bán kính phải là số nguyên từ ${PROJECT_HUB_MIN_RADIUS_METERS} đến ${PROJECT_HUB_MAX_RADIUS_METERS} m.`,
    };
  }
  const radiusMeters = Number(rawRadius);
  if (
    !Number.isSafeInteger(radiusMeters) ||
    radiusMeters < PROJECT_HUB_MIN_RADIUS_METERS ||
    radiusMeters > PROJECT_HUB_MAX_RADIUS_METERS
  ) {
    return {
      ok: false,
      message: `Bán kính phải là số nguyên từ ${PROJECT_HUB_MIN_RADIUS_METERS} đến ${PROJECT_HUB_MAX_RADIUS_METERS} m.`,
    };
  }

  return {
    ok: true,
    body: {
      expected_version: input.expectedVersion,
      address: rawAddress || null,
      latitude: Number(latitude.toFixed(7)),
      longitude: Number(longitude.toFixed(7)),
      radius_meters: radiusMeters,
      clear: false,
      reason: reason.reason,
      idempotency_key: input.idempotencyKey,
    },
  };
}

export function buildGrantTeamScopePayload(input: {
  teamId: string;
  expectedPairVersion: number;
  reason: string;
  idempotencyKey: string;
}): { ok: true; body: GrantTeamScopeBody } | { ok: false; message: string } {
  if (!input.teamId) return { ok: false, message: "Vui lòng chọn tổ đội." };
  const reason = validateReasonInput(input.reason);
  if (!reason.ok) return reason;
  return {
    ok: true,
    body: {
      team_id: input.teamId,
      expected_pair_version: Math.max(0, input.expectedPairVersion),
      effective_from: null,
      reason: reason.reason,
      idempotency_key: input.idempotencyKey,
    },
  };
}

export function isFinanceTabVisible(permissions: ProjectHubPermissions | null | undefined): boolean {
  return permissions?.can_view_finance_summary === true;
}

// ---------------------------------------------------------------------------
// Project Payroll Schedule (4 Milestones + T / T+1 Offsets)
// ---------------------------------------------------------------------------

export type PayrollScheduleFormDraft = {
  workdayCutoffDay: string;
  workdayCheckWindowDays: string;
  payrollPublishDay: string;
  payrollPublishMonthOffset: 0 | 1;
  payrollPayoutDay: string;
  payrollPayoutMonthOffset: 0 | 1;
  reason: string;
};

export function formatPayrollScheduleDayLabel(
  day: number | null | undefined,
  monthOffset?: 0 | 1 | null,
): string {
  if (day === null || day === undefined) return "Chưa thiết lập";
  const dayText = day === 31 ? "Cuối tháng" : `Ngày ${String(day).padStart(2, "0")}`;
  if (monthOffset === 0) return `${dayText} (Tháng T)`;
  if (monthOffset === 1) return `${dayText} (Tháng T+1)`;
  return dayText;
}

export function formatPayrollCheckWindowLabel(days: number | null | undefined): string {
  if (days === null || days === undefined) return "Chưa thiết lập";
  return `${days} ngày`;
}

export function payrollCycleStatusBadgeMeta(status: ProjectHubPayrollCycleStatus): {
  label: string;
  tone: BadgeTone;
} {
  switch (status) {
    case "WORKDAY_CHECKING":
      return { label: "Đang check công", tone: "warning" };
    case "WORKDAY_FINALIZED":
      return { label: "Đã chốt công", tone: "info" };
    case "PAYSLIP_PUBLISHED":
      return { label: "Đã có bảng lương", tone: "primary" };
    case "PAID":
      return { label: "Đã thanh toán", tone: "success" };
    case "NOT_STARTED":
    default:
      return { label: "Chưa mở kỳ", tone: "neutral" };
  }
}

export function profileToPayrollScheduleDraft(
  profile: Partial<ProjectHubPayrollSchedule>,
): PayrollScheduleFormDraft {
  return {
    workdayCutoffDay:
      profile.workday_cutoff_day !== null && profile.workday_cutoff_day !== undefined
        ? String(profile.workday_cutoff_day)
        : "",
    workdayCheckWindowDays:
      profile.workday_check_window_days !== null &&
      profile.workday_check_window_days !== undefined
        ? String(profile.workday_check_window_days)
        : "",
    payrollPublishDay:
      profile.payroll_publish_day !== null && profile.payroll_publish_day !== undefined
        ? String(profile.payroll_publish_day)
        : "",
    payrollPublishMonthOffset: profile.payroll_publish_month_offset === 0 ? 0 : 1,
    payrollPayoutDay:
      profile.payroll_payout_day !== null && profile.payroll_payout_day !== undefined
        ? String(profile.payroll_payout_day)
        : "",
    payrollPayoutMonthOffset: profile.payroll_payout_month_offset === 0 ? 0 : 1,
    reason: "",
  };
}

function parseOptionalIntField(
  raw: string,
  min: number,
  max: number,
  label: string,
): { ok: true; value: number | null } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) {
    return { ok: false, message: `${label} phải là số nguyên từ ${min} đến ${max}.` };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    return { ok: false, message: `${label} phải từ ${min} đến ${max}.` };
  }
  return { ok: true, value: parsed };
}

export function buildUpdatePayrollSchedulePayload(input: {
  profile: Pick<
    ProjectHubProfile,
    | "version"
    | "workday_cutoff_day"
    | "workday_check_window_days"
    | "payroll_publish_day"
    | "payroll_publish_month_offset"
    | "payroll_payout_day"
    | "payroll_payout_month_offset"
  >;
  draft: PayrollScheduleFormDraft;
  idempotencyKey: string;
}): { ok: true; body: UpdateProjectPayrollScheduleBody } | { ok: false; message: string } {
  const reason = validateReasonInput(input.draft.reason);
  if (!reason.ok) return reason;

  const cutoff = parseOptionalIntField(input.draft.workdayCutoffDay, 1, 31, "Ngày chốt công");
  if (!cutoff.ok) return cutoff;
  const checkWindow = parseOptionalIntField(
    input.draft.workdayCheckWindowDays,
    1,
    15,
    "Thời gian check công",
  );
  if (!checkWindow.ok) return checkWindow;
  const publishDay = parseOptionalIntField(
    input.draft.payrollPublishDay,
    1,
    31,
    "Ngày có bảng lương",
  );
  if (!publishDay.ok) return publishDay;
  const payoutDay = parseOptionalIntField(
    input.draft.payrollPayoutDay,
    1,
    31,
    "Ngày thanh toán lương",
  );
  if (!payoutDay.ok) return payoutDay;

  const publishOffset: 0 | 1 = input.draft.payrollPublishMonthOffset === 0 ? 0 : 1;
  const payoutOffset: 0 | 1 = input.draft.payrollPayoutMonthOffset === 0 ? 0 : 1;

  if (publishDay.value !== null && payoutDay.value !== null) {
    if (payoutOffset * 31 + payoutDay.value < publishOffset * 31 + publishDay.value) {
      return {
        ok: false,
        message: "Ngày thanh toán lương phải bằng hoặc sau ngày có bảng lương.",
      };
    }
  }

  const unchanged =
    cutoff.value === (input.profile.workday_cutoff_day ?? null) &&
    checkWindow.value === (input.profile.workday_check_window_days ?? null) &&
    publishDay.value === (input.profile.payroll_publish_day ?? null) &&
    publishOffset === (input.profile.payroll_publish_month_offset ?? 1) &&
    payoutDay.value === (input.profile.payroll_payout_day ?? null) &&
    payoutOffset === (input.profile.payroll_payout_month_offset ?? 1);

  if (unchanged) {
    return {
      ok: false,
      message: "Lịch chốt công & thanh toán lương chưa có thay đổi nào cần lưu.",
    };
  }

  return {
    ok: true,
    body: {
      expected_version: input.profile.version,
      workday_cutoff_day: cutoff.value,
      workday_check_window_days: checkWindow.value,
      payroll_publish_day: publishDay.value,
      payroll_publish_month_offset: publishOffset,
      payroll_payout_day: payoutDay.value,
      payroll_payout_month_offset: payoutOffset,
      reason: reason.reason,
      idempotency_key: input.idempotencyKey,
    },
  };
}
