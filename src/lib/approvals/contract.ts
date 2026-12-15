/**
 * Approval Hub Phase 1 — Shared contract, strict query parsers,
 * fail-closed response projectors, and Vietnamese error messages.
 *
 * Pure module (no server-only / node:* imports) so UI components and UI tests
 * can import types and helpers directly.
 */

export const APPROVAL_DEFAULT_LIMIT = 50;
export const APPROVAL_MAX_LIMIT = 100;
export const APPROVAL_MAX_OFFSET = 100_000;
export const APPROVAL_SEARCH_MAX_LENGTH = 200;
export const APPROVAL_PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

const CONTROL_CHAR_PATTERN = /[\x00-\x1F\x7F]/;
const DECIMAL_STRING_PATTERN = /^-?\d+(?:\.\d+)?$/;

export const APPROVAL_SOURCE_KINDS = [
  "SALARY_ADVANCE",
  "LEAVE_REQUEST",
  "ATTENDANCE_EXPLANATION",
  "CRM_DISPUTE",
  "CHANGE_REQUEST",
  "WORK_REPORT",
] as const;
export type ApprovalSourceKind = (typeof APPROVAL_SOURCE_KINDS)[number];

export const APPROVAL_INBOX_TABS = [
  "ACTION_REQUIRED",
  "MY_SUBMITTED",
  "MONITORING",
] as const;
export type ApprovalInboxTab = (typeof APPROVAL_INBOX_TABS)[number];

export const APPROVAL_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "APPROVAL_FORBIDDEN",
  "APPROVAL_INVALID_QUERY",
  "APPROVAL_UNAVAILABLE",
  "DISALLOWED_AUTHORITY_HEADER",
] as const;
export type ApprovalErrorCode = (typeof APPROVAL_ERROR_CODES)[number];

export const APPROVAL_ERROR_MESSAGES: Readonly<Record<ApprovalErrorCode, string>> =
  Object.freeze({
    UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
    ACTOR_NOT_AVAILABLE: "Tài khoản chưa được kích hoạt hoặc không hợp lệ.",
    APPROVAL_FORBIDDEN: "Tài khoản không có quyền truy cập Trung tâm Phê duyệt.",
    APPROVAL_INVALID_QUERY: "Tham số lọc danh sách phê duyệt không hợp lệ.",
    APPROVAL_UNAVAILABLE: "Trung tâm Phê duyệt tạm thời gián đoạn. Vui lòng thử lại sau.",
    DISALLOWED_AUTHORITY_HEADER: "Yêu cầu chứa header phân quyền không được phép.",
  });

export function approvalErrorMessage(code: ApprovalErrorCode): string {
  return APPROVAL_ERROR_MESSAGES[code] ?? APPROVAL_ERROR_MESSAGES.APPROVAL_UNAVAILABLE;
}

export function approvalHttpStatusForError(code: ApprovalErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "APPROVAL_FORBIDDEN":
    case "DISALLOWED_AUTHORITY_HEADER":
      return 403;
    case "APPROVAL_INVALID_QUERY":
      return 400;
    case "APPROVAL_UNAVAILABLE":
    default:
      return 503;
  }
}

export type ApprovalInboxItem = {
  item_uid: string;
  source_kind: ApprovalSourceKind;
  source_id: string;
  title: string;
  subtitle: string | null;
  requester_name: string | null;
  requester_code: string | null;
  project_id: string | null;
  project_name: string | null;
  status_code: string;
  status_label: string;
  amount_vnd: string | null;
  action_required: boolean;
  deep_link_path: string;
  quick_actions: string[];
  version: number | null;
  created_at: string;
  updated_at: string;
  meta: Record<string, unknown>;
};

export type ApprovalInboxResult = {
  total_count: number;
  limit: number;
  offset: number;
  has_more: boolean;
  items: ApprovalInboxItem[];
};

export type ApprovalCountsBySource = Record<ApprovalSourceKind, number>;

export type ApprovalCountsResult = {
  action_required_total: number;
  my_submitted_open: number;
  monitoring_total: number;
  by_source: ApprovalCountsBySource;
};

export type ApprovalInboxQuery = {
  tab: ApprovalInboxTab;
  source_kind: ApprovalSourceKind | null;
  project_id: string | null;
  search: string | null;
  limit: number;
  offset: number;
};

export type ApprovalParsed<T> =
  | { ok: true; value: T }
  | { ok: false; code: ApprovalErrorCode };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

const INBOX_QUERY_ALLOWED_KEYS = new Set([
  "tab",
  "source_kind",
  "project_id",
  "search",
  "limit",
  "offset",
]);

function parseIntQueryParam(
  raw: string | null,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (raw === null || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

export function parseApprovalInboxQuery(url: URL): ApprovalParsed<ApprovalInboxQuery> {
  const seen = new Set<string>();
  for (const key of url.searchParams.keys()) {
    if (!INBOX_QUERY_ALLOWED_KEYS.has(key) || seen.has(key)) {
      return { ok: false, code: "APPROVAL_INVALID_QUERY" };
    }
    seen.add(key);
  }

  const rawTab = url.searchParams.get("tab");
  const tab =
    rawTab === null || rawTab === ""
      ? "ACTION_REQUIRED"
      : isOneOf(rawTab, APPROVAL_INBOX_TABS)
        ? rawTab
        : null;
  if (tab === null) return { ok: false, code: "APPROVAL_INVALID_QUERY" };

  const rawSourceKind = url.searchParams.get("source_kind");
  const source_kind =
    rawSourceKind === null || rawSourceKind === ""
      ? null
      : isOneOf(rawSourceKind, APPROVAL_SOURCE_KINDS)
        ? rawSourceKind
        : undefined;
  if (source_kind === undefined) return { ok: false, code: "APPROVAL_INVALID_QUERY" };

  const rawProjectId = url.searchParams.get("project_id");
  let project_id: string | null = null;
  if (rawProjectId !== null && rawProjectId.trim() !== "") {
    const trimmed = rawProjectId.trim();
    if (!APPROVAL_PROJECT_ID_PATTERN.test(trimmed)) {
      return { ok: false, code: "APPROVAL_INVALID_QUERY" };
    }
    project_id = trimmed;
  }

  const rawSearch = url.searchParams.get("search");
  let search: string | null = null;
  if (rawSearch !== null && rawSearch.trim() !== "") {
    const trimmed = rawSearch.trim();
    if (trimmed.length > APPROVAL_SEARCH_MAX_LENGTH || CONTROL_CHAR_PATTERN.test(trimmed)) {
      return { ok: false, code: "APPROVAL_INVALID_QUERY" };
    }
    search = trimmed;
  }

  const limit = parseIntQueryParam(
    url.searchParams.get("limit"),
    APPROVAL_DEFAULT_LIMIT,
    1,
    APPROVAL_MAX_LIMIT,
  );
  const offset = parseIntQueryParam(
    url.searchParams.get("offset"),
    0,
    0,
    APPROVAL_MAX_OFFSET,
  );
  if (limit === null || offset === null) {
    return { ok: false, code: "APPROVAL_INVALID_QUERY" };
  }

  return {
    ok: true,
    value: {
      tab,
      source_kind,
      project_id,
      search,
      limit,
      offset,
    },
  };
}

export function parseApprovalCountsQuery(url: URL): ApprovalParsed<Record<string, never>> {
  if (!url.searchParams.keys().next().done) {
    return { ok: false, code: "APPROVAL_INVALID_QUERY" };
  }
  return { ok: true, value: {} };
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function nullableStr(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  return value.trim() === "" ? null : value;
}

function nonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function nullableNonNegInt(value: unknown): number | null | undefined {
  if (value === undefined || value === null) return null;
  return nonNegInt(value) ?? undefined;
}

function nullableDecimalString(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && DECIMAL_STRING_PATTERN.test(value)) return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(Object.is(value, -0) ? 0 : value);
  }
  return undefined;
}

export function projectApprovalInboxItem(value: unknown): ApprovalInboxItem | null {
  if (!isRecord(value)) return null;

  const item_uid = str(value.item_uid);
  const source_kind = isOneOf(value.source_kind, APPROVAL_SOURCE_KINDS) ? value.source_kind : null;
  const source_id = str(value.source_id);
  const title = str(value.title);
  const subtitle = nullableStr(value.subtitle);
  const requester_name = nullableStr(value.requester_name);
  const requester_code = nullableStr(value.requester_code);
  const project_id = nullableStr(value.project_id);
  const project_name = nullableStr(value.project_name);
  const status_code = str(value.status_code);
  const status_label = str(value.status_label);
  const amount_vnd = nullableDecimalString(value.amount_vnd);
  const action_required = typeof value.action_required === "boolean" ? value.action_required : null;
  const deep_link_path =
    typeof value.deep_link_path === "string" && value.deep_link_path.startsWith("/")
      ? value.deep_link_path
      : null;
  const version = nullableNonNegInt(value.version);
  const created_at = str(value.created_at);
  const updated_at = str(value.updated_at);

  if (!Array.isArray(value.quick_actions)) return null;
  const quick_actions: string[] = [];
  for (const action of value.quick_actions) {
    const cleanAction = str(action);
    if (!cleanAction) return null;
    quick_actions.push(cleanAction);
  }

  let meta: Record<string, unknown> | null = null;
  if (value.meta === undefined || value.meta === null) {
    meta = {};
  } else if (isRecord(value.meta)) {
    meta = value.meta;
  }

  if (
    !item_uid ||
    !source_kind ||
    !source_id ||
    !title ||
    subtitle === undefined ||
    requester_name === undefined ||
    requester_code === undefined ||
    project_id === undefined ||
    project_name === undefined ||
    !status_code ||
    !status_label ||
    amount_vnd === undefined ||
    action_required === null ||
    !deep_link_path ||
    version === undefined ||
    !created_at ||
    !updated_at ||
    meta === null
  ) {
    return null;
  }

  return {
    item_uid,
    source_kind,
    source_id,
    title,
    subtitle,
    requester_name,
    requester_code,
    project_id,
    project_name,
    status_code,
    status_label,
    amount_vnd,
    action_required,
    deep_link_path,
    quick_actions,
    version,
    created_at,
    updated_at,
    meta,
  };
}

export function projectApprovalInboxResult(value: unknown): ApprovalInboxResult | null {
  if (!isRecord(value)) return null;

  const total_count = nonNegInt(value.total_count);
  const limit = nonNegInt(value.limit);
  const offset = nonNegInt(value.offset);
  const has_more = typeof value.has_more === "boolean" ? value.has_more : null;
  if (
    total_count === null ||
    limit === null ||
    limit < 1 ||
    offset === null ||
    has_more === null ||
    !Array.isArray(value.items)
  ) {
    return null;
  }

  const items: ApprovalInboxItem[] = [];
  for (const rawItem of value.items) {
    const projected = projectApprovalInboxItem(rawItem);
    if (!projected) return null;
    items.push(projected);
  }

  return {
    total_count,
    limit,
    offset,
    has_more,
    items,
  };
}

export function projectApprovalCountsResult(value: unknown): ApprovalCountsResult | null {
  if (!isRecord(value)) return null;

  const action_required_total = nonNegInt(value.action_required_total);
  const my_submitted_open = nonNegInt(value.my_submitted_open);
  const monitoring_total = nonNegInt(value.monitoring_total);

  if (
    action_required_total === null ||
    my_submitted_open === null ||
    monitoring_total === null ||
    !isRecord(value.by_source)
  ) {
    return null;
  }

  const bySource = {} as Record<ApprovalSourceKind, number>;
  for (const kind of APPROVAL_SOURCE_KINDS) {
    const count = nonNegInt(value.by_source[kind]);
    if (count === null) return null;
    bySource[kind] = count;
  }

  return {
    action_required_total,
    my_submitted_open,
    monitoring_total,
    by_source: bySource,
  };
}
