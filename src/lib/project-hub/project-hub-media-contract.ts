/**
 * Project Hub 360 — Project Media & Public Gallery shared contract,
 * strict request validators, fail-closed response projectors, and sanitized Vietnamese errors.
 *
 * Pure module (no server-only / node:* imports) so client components and UI tests
 * can import types, URL builders, and error helpers directly.
 */

export const PROJECT_MEDIA_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const PROJECT_MEDIA_MAX_FILES_PER_UPLOAD = 20;
export const PROJECT_MEDIA_MAX_INPUT_PIXELS = 40_000_000;
export const PROJECT_MEDIA_MIN_DIMENSION = 16;
export const PROJECT_MEDIA_MAX_DIMENSION = 1920;
export const PROJECT_MEDIA_WEBP_QUALITY = 82;

export const PROJECT_MEDIA_ALBUM_TITLE_MAX_LENGTH = 120;
export const PROJECT_MEDIA_ALBUM_DESCRIPTION_MAX_LENGTH = 500;
export const PROJECT_MEDIA_CAPTION_MAX_LENGTH = 300;
export const PROJECT_MEDIA_SORT_ORDER_MIN = 0;
export const PROJECT_MEDIA_SORT_ORDER_MAX = 10_000;

export const PROJECT_MEDIA_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const PROJECT_MEDIA_SHA256_PATTERN = /^[0-9a-f]{64}$/i;
const CONTROL_CHAR_PATTERN = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/;

export const PROJECT_MEDIA_DELETE_MODES = [
  "EMPTY_ONLY",
  "DELETE_WITH_PHOTOS",
  "MOVE_PHOTOS",
] as const;
export type ProjectMediaDeleteMode = (typeof PROJECT_MEDIA_DELETE_MODES)[number];

export const PROJECT_MEDIA_ERROR_CODES = [
  "UNAUTHENTICATED",
  "ACTOR_NOT_AVAILABLE",
  "CSRF_REJECTED",
  "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  "CONTENT_TYPE_INVALID",
  "BODY_INVALID",
  "VERSION_CONFLICT",
  "PROJECT_HUB_FORBIDDEN",
  "PROJECT_NOT_FOUND",
  "PROJECT_INPUT_INVALID",
  "PROJECT_MEDIA_DENIED",
  "PROJECT_MEDIA_ALBUM_NOT_FOUND",
  "PROJECT_MEDIA_PHOTO_NOT_FOUND",
  "PROJECT_MEDIA_ALBUM_TITLE_EXISTS",
  "PROJECT_MEDIA_ALBUM_NOT_EMPTY",
  "PROJECT_MEDIA_FILE_INVALID",
  "PROJECT_MEDIA_STORAGE_UNAVAILABLE",
  "PROJECT_UNAVAILABLE",
] as const;
export type ProjectMediaErrorCode = (typeof PROJECT_MEDIA_ERROR_CODES)[number];

export const PROJECT_MEDIA_ERROR_MESSAGES: Readonly<Record<ProjectMediaErrorCode, string>> =
  Object.freeze({
    UNAUTHENTICATED: "Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.",
    ACTOR_NOT_AVAILABLE: "Tài khoản chưa được kích hoạt hoặc không hợp lệ.",
    CSRF_REJECTED: "Yêu cầu không hợp lệ (sai nguồn gốc truy cập).",
    CLIENT_AUTHORITY_FIELD_FORBIDDEN: "Dữ liệu gửi lên chứa trường phân quyền không được phép.",
    CONTENT_TYPE_INVALID: "Định dạng dữ liệu yêu cầu không hợp lệ.",
    BODY_INVALID: "Dữ liệu gửi lên không đúng định dạng hợp lệ.",
    VERSION_CONFLICT:
      "Dữ liệu album đã được người khác cập nhật. Vui lòng tải lại trang rồi thử lại.",
    PROJECT_HUB_FORBIDDEN: "Tài khoản không có quyền truy cập Trung tâm Dự án.",
    PROJECT_NOT_FOUND: "Không tìm thấy dự án yêu cầu.",
    PROJECT_INPUT_INVALID: "Thông tin media dự án nhập vào không hợp lệ.",
    PROJECT_MEDIA_DENIED: "Bạn không có quyền quản lý thư viện ảnh của dự án này.",
    PROJECT_MEDIA_ALBUM_NOT_FOUND: "Không tìm thấy album ảnh yêu cầu.",
    PROJECT_MEDIA_PHOTO_NOT_FOUND: "Không tìm thấy ảnh yêu cầu.",
    PROJECT_MEDIA_ALBUM_TITLE_EXISTS: "Tên album ảnh đã tồn tại trong dự án này.",
    PROJECT_MEDIA_ALBUM_NOT_EMPTY:
      "Album vẫn còn ảnh. Vui lòng chọn di chuyển hoặc xóa kèm ảnh.",
    PROJECT_MEDIA_FILE_INVALID:
      "Tệp ảnh không hợp lệ (chỉ hỗ trợ JPEG, PNG, WebP tối đa 10 MB).",
    PROJECT_MEDIA_STORAGE_UNAVAILABLE:
      "Hệ thống lưu trữ ảnh tạm thời gián đoạn. Vui lòng thử lại sau.",
    PROJECT_UNAVAILABLE: "Hệ thống Trung tâm Dự án tạm thời gián đoạn. Vui lòng thử lại sau.",
  });

export function projectMediaErrorMessage(code: ProjectMediaErrorCode): string {
  return PROJECT_MEDIA_ERROR_MESSAGES[code] ?? PROJECT_MEDIA_ERROR_MESSAGES.PROJECT_UNAVAILABLE;
}

export function projectMediaHttpStatusForError(code: ProjectMediaErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "ACTOR_NOT_AVAILABLE":
    case "CSRF_REJECTED":
    case "PROJECT_HUB_FORBIDDEN":
    case "PROJECT_MEDIA_DENIED":
      return 403;
    case "PROJECT_NOT_FOUND":
    case "PROJECT_MEDIA_ALBUM_NOT_FOUND":
    case "PROJECT_MEDIA_PHOTO_NOT_FOUND":
      return 404;
    case "VERSION_CONFLICT":
    case "PROJECT_MEDIA_ALBUM_TITLE_EXISTS":
    case "PROJECT_MEDIA_ALBUM_NOT_EMPTY":
      return 409;
    case "CLIENT_AUTHORITY_FIELD_FORBIDDEN":
    case "CONTENT_TYPE_INVALID":
    case "BODY_INVALID":
    case "PROJECT_INPUT_INVALID":
    case "PROJECT_MEDIA_FILE_INVALID":
      return 400;
    case "PROJECT_MEDIA_STORAGE_UNAVAILABLE":
    case "PROJECT_UNAVAILABLE":
    default:
      return 503;
  }
}

export function buildProjectMediaPhotoUrl(projectId: string, photoId: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/media/photos/${photoId}`;
}

export function buildPublicProjectPhotoUrl(photoId: string): string {
  return `/api/public/project-photos/${photoId}`;
}

// ---------------------------------------------------------------------------
// Response Types
// ---------------------------------------------------------------------------

export type ProjectMediaPhoto = {
  photo_id: string;
  project_id: string;
  album_id: string;
  mime_type: string;
  byte_size: number;
  width: number;
  height: number;
  sha256: string;
  caption: string | null;
  is_cover: boolean;
  sort_order: number;
  uploaded_by_user_id: string | null;
  uploaded_by_display_name: string | null;
  created_at: string;
  updated_at: string;
};

export type ProjectMediaAlbumSummary = {
  album_id: string;
  project_id: string;
  title: string;
  description: string | null;
  is_public: boolean;
  sort_order: number;
  version: number;
  photo_count: number;
  cover_photo_id: string | null;
  created_at: string;
  updated_at: string;
};

export type ProjectMediaAlbum = ProjectMediaAlbumSummary & {
  photos: readonly ProjectMediaPhoto[];
};

export type ProjectHubMediaOverview = {
  project_id: string;
  project_name: string;
  can_manage_media: boolean;
  total_photo_count: number;
  cover_photo_id: string | null;
  albums: readonly ProjectMediaAlbum[];
};

export type ProjectMediaDeleteAlbumResult = {
  album_id: string;
  deleted: boolean;
  moved_photo_count: number;
  deleted_photo_count: number;
};

export type ProjectMediaDeleteAlbumRpcResult = ProjectMediaDeleteAlbumResult & {
  deleted_storage_keys: readonly string[];
};

export type ProjectMediaRegisterPhotoResult = {
  album: ProjectMediaAlbumSummary;
  photo: ProjectMediaPhoto;
};

export type ProjectMediaDeletePhotoResult = {
  photo_id: string;
  album_id: string;
  deleted: boolean;
};

export type ProjectMediaDeletePhotoRpcResult = ProjectMediaDeletePhotoResult & {
  storage_key: string | null;
};

export type ProjectMediaPhotoMeta = {
  photo_id: string;
  project_id: string;
  album_id: string;
  storage_key: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
};

export type PublicJobMediaPhoto = {
  photo_id: string;
  album_id: string;
  caption: string | null;
  width: number;
  height: number;
  is_cover: boolean;
  sort_order: number;
  url: string;
};

export type PublicJobMediaAlbum = {
  album_id: string;
  title: string;
  description: string | null;
  sort_order: number;
  photo_count: number;
  photos: readonly PublicJobMediaPhoto[];
};

export type PublicJobProjectMedia = {
  canonical_slug: string;
  total_photo_count: number;
  cover_photo_id: string | null;
  albums: readonly PublicJobMediaAlbum[];
};

export type PublicProjectPhotoMeta = {
  photo_id: string;
  storage_key: string;
  mime_type: string;
  byte_size: number;
  sha256: string;
};

export type ProjectMediaManageAssertion = {
  project_id: string;
  can_manage_media: true;
};

// ---------------------------------------------------------------------------
// Request Types & Validators
// ---------------------------------------------------------------------------

export type ProjectMediaParsed<T> =
  | { ok: true; value: T }
  | { ok: false; code: ProjectMediaErrorCode };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).sort().join(",") === [...keys].sort().join(",");
}

function fail<T = never>(code: ProjectMediaErrorCode): ProjectMediaParsed<T> {
  return { ok: false, code };
}

export function isMediaUuid(value: unknown): value is string {
  return typeof value === "string" && PROJECT_MEDIA_UUID_PATTERN.test(value);
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

function normalizeText(
  value: unknown,
  max: number,
  options: { allowNewlines?: boolean } = {},
): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const pattern = options.allowNewlines ? CONTROL_CHAR_PATTERN : /[\x00-\x1F\x7F]/;
  if (pattern.test(value)) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return trimmed.length <= max ? trimmed : undefined;
}

function parseVersion(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function parseSortOrder(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= PROJECT_MEDIA_SORT_ORDER_MIN &&
    value <= PROJECT_MEDIA_SORT_ORDER_MAX
    ? value
    : null;
}

export function parseMediaUuidParam(raw: unknown): ProjectMediaParsed<string> {
  if (!isMediaUuid(raw)) return fail("PROJECT_INPUT_INVALID");
  return { ok: true, value: raw.trim().toLowerCase() };
}

export function parseAlbumTitleText(raw: unknown): string | null {
  const normalized = normalizeText(raw, PROJECT_MEDIA_ALBUM_TITLE_MAX_LENGTH);
  return typeof normalized === "string" ? normalized : null;
}

export function parseAlbumDescriptionText(raw: unknown): string | null | undefined {
  return normalizeText(raw, PROJECT_MEDIA_ALBUM_DESCRIPTION_MAX_LENGTH, { allowNewlines: true });
}

export function parsePhotoCaptionText(raw: unknown): string | null | undefined {
  return normalizeText(raw, PROJECT_MEDIA_CAPTION_MAX_LENGTH);
}

export type CreateMediaAlbumBody = {
  title: string;
  description: string | null;
  is_public: boolean;
  sort_order: number;
};

const CREATE_ALBUM_ALLOWED_KEYS = new Set(["title", "description", "is_public", "sort_order"]);

export function parseCreateMediaAlbumBody(
  body: unknown,
): ProjectMediaParsed<CreateMediaAlbumBody> {
  if (!isRecord(body) || Object.keys(body).some((k) => !CREATE_ALBUM_ALLOWED_KEYS.has(k))) {
    return fail("PROJECT_INPUT_INVALID");
  }
  const title = parseAlbumTitleText(body.title);
  const description = parseAlbumDescriptionText(body.description);
  const is_public =
    body.is_public === undefined
      ? false
      : typeof body.is_public === "boolean"
        ? body.is_public
        : null;
  const sort_order =
    body.sort_order === undefined ? 0 : parseSortOrder(body.sort_order);

  if (!title || description === undefined || is_public === null || sort_order === null) {
    return fail("PROJECT_INPUT_INVALID");
  }

  return { ok: true, value: { title, description, is_public, sort_order } };
}

export type UpdateMediaAlbumPatch = {
  title?: string;
  description?: string | null;
  is_public?: boolean;
  sort_order?: number;
};

export type UpdateMediaAlbumBody = {
  expected_version: number;
  patch: UpdateMediaAlbumPatch;
};

const ALBUM_PATCH_ALLOWED_KEYS = new Set(["title", "description", "is_public", "sort_order"]);
const ALBUM_UPDATE_ENVELOPE_KEYS = new Set(["expected_version", "patch"]);

export function parseUpdateMediaAlbumBody(
  body: unknown,
): ProjectMediaParsed<UpdateMediaAlbumBody> {
  if (!isRecord(body)) return fail("PROJECT_INPUT_INVALID");
  const expected_version = parseVersion(body.expected_version);
  if (expected_version === null) return fail("PROJECT_INPUT_INVALID");

  let rawPatch: Record<string, unknown>;
  if ("patch" in body) {
    if (Object.keys(body).some((k) => !ALBUM_UPDATE_ENVELOPE_KEYS.has(k)) || !isRecord(body.patch)) {
      return fail("PROJECT_INPUT_INVALID");
    }
    rawPatch = body.patch;
  } else {
    rawPatch = {};
    for (const [k, v] of Object.entries(body)) {
      if (k === "expected_version") continue;
      if (!ALBUM_PATCH_ALLOWED_KEYS.has(k)) return fail("PROJECT_INPUT_INVALID");
      rawPatch[k] = v;
    }
  }

  const patchKeys = Object.keys(rawPatch);
  if (patchKeys.length === 0 || patchKeys.some((k) => !ALBUM_PATCH_ALLOWED_KEYS.has(k))) {
    return fail("PROJECT_INPUT_INVALID");
  }

  const patch: UpdateMediaAlbumPatch = {};
  if ("title" in rawPatch) {
    const title = parseAlbumTitleText(rawPatch.title);
    if (!title) return fail("PROJECT_INPUT_INVALID");
    patch.title = title;
  }
  if ("description" in rawPatch) {
    const description = parseAlbumDescriptionText(rawPatch.description);
    if (description === undefined) return fail("PROJECT_INPUT_INVALID");
    patch.description = description;
  }
  if ("is_public" in rawPatch) {
    if (typeof rawPatch.is_public !== "boolean") return fail("PROJECT_INPUT_INVALID");
    patch.is_public = rawPatch.is_public;
  }
  if ("sort_order" in rawPatch) {
    const sort_order = parseSortOrder(rawPatch.sort_order);
    if (sort_order === null) return fail("PROJECT_INPUT_INVALID");
    patch.sort_order = sort_order;
  }

  return { ok: true, value: { expected_version, patch } };
}

export type DeleteMediaAlbumBody = {
  expected_version: number;
  mode: ProjectMediaDeleteMode;
  target_album_id: string | null;
};

const DELETE_ALBUM_ALLOWED_KEYS = new Set(["expected_version", "mode", "target_album_id"]);

export function parseDeleteMediaAlbumBody(
  body: unknown,
): ProjectMediaParsed<DeleteMediaAlbumBody> {
  if (!isRecord(body) || Object.keys(body).some((k) => !DELETE_ALBUM_ALLOWED_KEYS.has(k))) {
    return fail("PROJECT_INPUT_INVALID");
  }
  const expected_version = parseVersion(body.expected_version);
  const mode =
    body.mode === undefined
      ? "EMPTY_ONLY"
      : isOneOf(body.mode, PROJECT_MEDIA_DELETE_MODES)
        ? body.mode
        : null;
  if (expected_version === null || mode === null) {
    return fail("PROJECT_INPUT_INVALID");
  }

  let target_album_id: string | null = null;
  if (mode === "MOVE_PHOTOS") {
    if (!isMediaUuid(body.target_album_id)) return fail("PROJECT_INPUT_INVALID");
    target_album_id = body.target_album_id.trim().toLowerCase();
  } else if (body.target_album_id !== undefined && body.target_album_id !== null) {
    return fail("PROJECT_INPUT_INVALID");
  }

  return { ok: true, value: { expected_version, mode, target_album_id } };
}

export type UpdateMediaPhotoPatch = {
  album_id?: string;
  caption?: string | null;
  is_cover?: boolean;
  sort_order?: number;
};

const PHOTO_PATCH_ALLOWED_KEYS = new Set(["album_id", "caption", "is_cover", "sort_order"]);

export function parseUpdateMediaPhotoBody(
  body: unknown,
): ProjectMediaParsed<UpdateMediaPhotoPatch> {
  if (!isRecord(body)) return fail("PROJECT_INPUT_INVALID");
  const keys = Object.keys(body);
  if (keys.length === 0 || keys.some((k) => !PHOTO_PATCH_ALLOWED_KEYS.has(k))) {
    return fail("PROJECT_INPUT_INVALID");
  }

  const patch: UpdateMediaPhotoPatch = {};
  if ("album_id" in body) {
    if (!isMediaUuid(body.album_id)) return fail("PROJECT_INPUT_INVALID");
    patch.album_id = body.album_id.trim().toLowerCase();
  }
  if ("caption" in body) {
    const caption = parsePhotoCaptionText(body.caption);
    if (caption === undefined) return fail("PROJECT_INPUT_INVALID");
    patch.caption = caption;
  }
  if ("is_cover" in body) {
    if (typeof body.is_cover !== "boolean") return fail("PROJECT_INPUT_INVALID");
    patch.is_cover = body.is_cover;
  }
  if ("sort_order" in body) {
    const sort_order = parseSortOrder(body.sort_order);
    if (sort_order === null) return fail("PROJECT_INPUT_INVALID");
    patch.sort_order = sort_order;
  }

  return { ok: true, value: patch };
}

// ---------------------------------------------------------------------------
// Strict Response Projectors
// ---------------------------------------------------------------------------

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

function nullableStr(v: unknown): string | null | undefined {
  if (v === null) return null;
  return typeof v === "string" ? (v.trim() === "" ? null : v) : undefined;
}

function bool(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

function nonNegInt(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function posInt(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 1 ? v : null;
}

function nullablePosInt(v: unknown): number | null | undefined {
  return v === null ? null : (posInt(v) ?? undefined);
}

function nullableUuid(v: unknown): string | null | undefined {
  if (v === null) return null;
  return isMediaUuid(v) ? v.trim().toLowerCase() : undefined;
}

function projectArray<T>(
  raw: unknown,
  itemProjector: (item: unknown) => T | null,
): T[] | null {
  if (!Array.isArray(raw)) return null;
  const out: T[] = [];
  for (const item of raw) {
    const projected = itemProjector(item);
    if (projected === null) return null;
    out.push(projected);
  }
  return out;
}

const PHOTO_KEYS = [
  "photo_id",
  "project_id",
  "album_id",
  "mime_type",
  "byte_size",
  "width",
  "height",
  "sha256",
  "caption",
  "is_cover",
  "sort_order",
  "uploaded_by_user_id",
  "uploaded_by_display_name",
  "created_at",
  "updated_at",
] as const;

export function projectProjectMediaPhoto(value: unknown): ProjectMediaPhoto | null {
  if (!isRecord(value) || !exactKeys(value, PHOTO_KEYS)) return null;
  const photo_id = isMediaUuid(value.photo_id) ? value.photo_id.trim().toLowerCase() : null;
  const project_id = str(value.project_id);
  const album_id = isMediaUuid(value.album_id) ? value.album_id.trim().toLowerCase() : null;
  const mime_type = str(value.mime_type);
  const byte_size = posInt(value.byte_size);
  const width = posInt(value.width);
  const height = posInt(value.height);
  const sha256 =
    typeof value.sha256 === "string" && PROJECT_MEDIA_SHA256_PATTERN.test(value.sha256.trim())
      ? value.sha256.trim().toLowerCase()
      : null;
  const caption = nullableStr(value.caption);
  const is_cover = bool(value.is_cover);
  const sort_order = nonNegInt(value.sort_order);
  const uploaded_by_user_id = nullableUuid(value.uploaded_by_user_id);
  const uploaded_by_display_name = nullableStr(value.uploaded_by_display_name);
  const created_at = str(value.created_at);
  const updated_at = str(value.updated_at);

  if (
    !photo_id ||
    !project_id ||
    !album_id ||
    !mime_type ||
    byte_size === null ||
    width === null ||
    height === null ||
    !sha256 ||
    caption === undefined ||
    is_cover === null ||
    sort_order === null ||
    uploaded_by_user_id === undefined ||
    uploaded_by_display_name === undefined ||
    !created_at ||
    !updated_at
  ) {
    return null;
  }

  return {
    photo_id,
    project_id,
    album_id,
    mime_type,
    byte_size,
    width,
    height,
    sha256,
    caption,
    is_cover,
    sort_order,
    uploaded_by_user_id,
    uploaded_by_display_name,
    created_at,
    updated_at,
  };
}

const ALBUM_SUMMARY_KEYS = [
  "album_id",
  "project_id",
  "title",
  "description",
  "is_public",
  "sort_order",
  "version",
  "photo_count",
  "cover_photo_id",
  "created_at",
  "updated_at",
] as const;

const ALBUM_WITH_PHOTOS_KEYS = [...ALBUM_SUMMARY_KEYS, "photos"] as const;

function projectAlbumBase(value: Record<string, unknown>): ProjectMediaAlbumSummary | null {
  const album_id = isMediaUuid(value.album_id) ? value.album_id.trim().toLowerCase() : null;
  const project_id = str(value.project_id);
  const title = str(value.title);
  const description = nullableStr(value.description);
  const is_public = bool(value.is_public);
  const sort_order = nonNegInt(value.sort_order);
  const version = nonNegInt(value.version);
  const photo_count = nonNegInt(value.photo_count);
  const cover_photo_id = nullableUuid(value.cover_photo_id);
  const created_at = str(value.created_at);
  const updated_at = str(value.updated_at);

  if (
    !album_id ||
    !project_id ||
    !title ||
    description === undefined ||
    is_public === null ||
    sort_order === null ||
    version === null ||
    photo_count === null ||
    cover_photo_id === undefined ||
    !created_at ||
    !updated_at
  ) {
    return null;
  }

  return {
    album_id,
    project_id,
    title,
    description,
    is_public,
    sort_order,
    version,
    photo_count,
    cover_photo_id,
    created_at,
    updated_at,
  };
}

export function projectProjectMediaAlbumSummary(value: unknown): ProjectMediaAlbumSummary | null {
  if (!isRecord(value)) return null;
  if (exactKeys(value, ALBUM_SUMMARY_KEYS)) {
    return projectAlbumBase(value);
  }
  if (exactKeys(value, ALBUM_WITH_PHOTOS_KEYS)) {
    const photos = projectArray(value.photos, projectProjectMediaPhoto);
    if (!photos) return null;
    return projectAlbumBase(value);
  }
  return null;
}

function projectAlbumWithPhotos(value: unknown): ProjectMediaAlbum | null {
  if (!isRecord(value) || !exactKeys(value, ALBUM_WITH_PHOTOS_KEYS)) return null;
  const base = projectAlbumBase(value);
  const photos = projectArray(value.photos, projectProjectMediaPhoto);
  if (!base || !photos) return null;
  return { ...base, photos };
}

export function projectProjectHubMediaOverview(value: unknown): ProjectHubMediaOverview | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "project_id",
      "project_name",
      "can_manage_media",
      "total_photo_count",
      "cover_photo_id",
      "albums",
    ])
  ) {
    return null;
  }

  const project_id = str(value.project_id);
  const project_name = str(value.project_name);
  const can_manage_media = bool(value.can_manage_media);
  const total_photo_count = nonNegInt(value.total_photo_count);
  const cover_photo_id = nullableUuid(value.cover_photo_id);
  const albums = projectArray(value.albums, projectAlbumWithPhotos);

  if (
    !project_id ||
    !project_name ||
    can_manage_media === null ||
    total_photo_count === null ||
    cover_photo_id === undefined ||
    !albums
  ) {
    return null;
  }

  return {
    project_id,
    project_name,
    can_manage_media,
    total_photo_count,
    cover_photo_id,
    albums,
  };
}

export function projectProjectMediaDeleteAlbumRpcResult(
  value: unknown,
): ProjectMediaDeleteAlbumRpcResult | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "album_id",
      "deleted",
      "moved_photo_count",
      "deleted_photo_count",
      "deleted_storage_keys",
    ])
  ) {
    return null;
  }
  const album_id = isMediaUuid(value.album_id) ? value.album_id.trim().toLowerCase() : null;
  const deleted = bool(value.deleted);
  const moved_photo_count = nonNegInt(value.moved_photo_count);
  const deleted_photo_count = nonNegInt(value.deleted_photo_count);
  const deleted_storage_keys = projectArray(value.deleted_storage_keys, str);

  if (
    !album_id ||
    deleted === null ||
    moved_photo_count === null ||
    deleted_photo_count === null ||
    !deleted_storage_keys
  ) {
    return null;
  }

  return {
    album_id,
    deleted,
    moved_photo_count,
    deleted_photo_count,
    deleted_storage_keys,
  };
}

export function projectProjectMediaRegisterPhotoResult(
  value: unknown,
): ProjectMediaRegisterPhotoResult | null {
  if (!isRecord(value) || !exactKeys(value, ["album", "photo"])) return null;
  const album = projectProjectMediaAlbumSummary(value.album);
  const photo = projectProjectMediaPhoto(value.photo);
  if (!album || !photo) return null;
  return { album, photo };
}

export function projectProjectMediaDeletePhotoRpcResult(
  value: unknown,
): ProjectMediaDeletePhotoRpcResult | null {
  if (
    !isRecord(value) ||
    !exactKeys(value, ["photo_id", "album_id", "deleted", "storage_key"])
  ) {
    return null;
  }
  const photo_id = isMediaUuid(value.photo_id) ? value.photo_id.trim().toLowerCase() : null;
  const album_id = isMediaUuid(value.album_id) ? value.album_id.trim().toLowerCase() : null;
  const deleted = bool(value.deleted);
  const storage_key = nullableStr(value.storage_key);

  if (!photo_id || !album_id || deleted === null || storage_key === undefined) {
    return null;
  }
  return { photo_id, album_id, deleted, storage_key };
}

export function projectProjectMediaPhotoMeta(value: unknown): ProjectMediaPhotoMeta | null {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !exactKeys(value, [
      "photo_id",
      "project_id",
      "album_id",
      "storage_key",
      "mime_type",
      "byte_size",
      "sha256",
    ])
  ) {
    return null;
  }
  const photo_id = isMediaUuid(value.photo_id) ? value.photo_id.trim().toLowerCase() : null;
  const project_id = str(value.project_id);
  const album_id = isMediaUuid(value.album_id) ? value.album_id.trim().toLowerCase() : null;
  const storage_key = str(value.storage_key);
  const mime_type = str(value.mime_type);
  const byte_size = posInt(value.byte_size);
  const sha256 =
    typeof value.sha256 === "string" && PROJECT_MEDIA_SHA256_PATTERN.test(value.sha256.trim())
      ? value.sha256.trim().toLowerCase()
      : null;

  if (
    !photo_id ||
    !project_id ||
    !album_id ||
    !storage_key ||
    !mime_type ||
    byte_size === null ||
    !sha256
  ) {
    return null;
  }
  return { photo_id, project_id, album_id, storage_key, mime_type, byte_size, sha256 };
}

export function projectPublicJobProjectMedia(value: unknown): PublicJobProjectMedia | null {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !exactKeys(value, ["canonical_slug", "total_photo_count", "cover_photo_id", "albums"])
  ) {
    return null;
  }

  const canonical_slug = str(value.canonical_slug);
  const total_photo_count = nonNegInt(value.total_photo_count);
  const cover_photo_id = nullableUuid(value.cover_photo_id);
  const albums = projectArray(value.albums, (albumRaw): PublicJobMediaAlbum | null => {
    if (
      !isRecord(albumRaw) ||
      !exactKeys(albumRaw, ["album_id", "title", "description", "sort_order", "photo_count", "photos"])
    ) {
      return null;
    }
    const album_id = isMediaUuid(albumRaw.album_id) ? albumRaw.album_id.trim().toLowerCase() : null;
    const title = str(albumRaw.title);
    const description = nullableStr(albumRaw.description);
    const sort_order = nonNegInt(albumRaw.sort_order);
    const photo_count = nonNegInt(albumRaw.photo_count);
    const photos = projectArray(albumRaw.photos, (photoRaw): PublicJobMediaPhoto | null => {
      if (
        !isRecord(photoRaw) ||
        !exactKeys(photoRaw, [
          "photo_id",
          "album_id",
          "caption",
          "width",
          "height",
          "is_cover",
          "sort_order",
          "url",
        ])
      ) {
        return null;
      }
      const photo_id = isMediaUuid(photoRaw.photo_id)
        ? photoRaw.photo_id.trim().toLowerCase()
        : null;
      const photo_album_id = isMediaUuid(photoRaw.album_id)
        ? photoRaw.album_id.trim().toLowerCase()
        : null;
      const caption = nullableStr(photoRaw.caption);
      const width = posInt(photoRaw.width);
      const height = posInt(photoRaw.height);
      const is_cover = bool(photoRaw.is_cover);
      const photo_sort_order = nonNegInt(photoRaw.sort_order);
      const url = str(photoRaw.url);
      if (
        !photo_id ||
        !photo_album_id ||
        caption === undefined ||
        width === null ||
        height === null ||
        is_cover === null ||
        photo_sort_order === null ||
        !url
      ) {
        return null;
      }
      return {
        photo_id,
        album_id: photo_album_id,
        caption,
        width,
        height,
        is_cover,
        sort_order: photo_sort_order,
        url,
      };
    });

    if (
      !album_id ||
      !title ||
      description === undefined ||
      sort_order === null ||
      photo_count === null ||
      !photos
    ) {
      return null;
    }
    return {
      album_id,
      title,
      description,
      sort_order,
      photo_count,
      photos,
    };
  });

  if (!canonical_slug || total_photo_count === null || cover_photo_id === undefined || !albums) {
    return null;
  }

  return { canonical_slug, total_photo_count, cover_photo_id, albums };
}

export function projectPublicProjectPhotoMeta(value: unknown): PublicProjectPhotoMeta | null {
  if (value === null) return null;
  if (
    !isRecord(value) ||
    !exactKeys(value, ["photo_id", "storage_key", "mime_type", "byte_size", "sha256"])
  ) {
    return null;
  }
  const photo_id = isMediaUuid(value.photo_id) ? value.photo_id.trim().toLowerCase() : null;
  const storage_key = str(value.storage_key);
  const mime_type = str(value.mime_type);
  const byte_size = posInt(value.byte_size);
  const sha256 =
    typeof value.sha256 === "string" && PROJECT_MEDIA_SHA256_PATTERN.test(value.sha256.trim())
      ? value.sha256.trim().toLowerCase()
      : null;

  if (!photo_id || !storage_key || !mime_type || byte_size === null || !sha256) {
    return null;
  }
  return { photo_id, storage_key, mime_type, byte_size, sha256 };
}

export { nullablePosInt };
