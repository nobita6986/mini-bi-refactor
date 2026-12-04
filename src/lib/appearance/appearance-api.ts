import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { hasPairedFullAdminAuthority } from "../admin/effective-access-page-guard.ts";
import type { DirectEntrySessionResult } from "../auth/direct-entry-session-core.ts";
import { isSameOriginAuthRequest } from "../auth/same-origin-auth-request.ts";
import { failJson, noStoreJson } from "../http/direct-entry-api-guard.ts";
import {
  APPEARANCE_JSON_MAX_BODY_BYTES,
  AppearanceValidationError,
  FAVICON_MAX_BYTES,
  LOGO_MAX_BYTES,
  appearanceHttpStatusForError,
  buildAdminBrandingAssetUrl,
  containsForbiddenAuthorityKey,
  isAppearanceUuid,
  validateBrandingMutationBody,
  validateSaveThemeSettingsBody,
  type AppearanceErrorCode,
  type BrandingAssetKind,
  type UploadedBrandingAsset,
} from "./contract.ts";
import {
  sanitizeBrandingAsset,
  type BrandingStorage,
} from "./branding-storage.ts";
import type { AppearanceRepository } from "./repository.ts";
import { invalidateOrgAppearanceCache } from "./server-appearance.ts";

const DISALLOWED_AUTHORITY_HEADERS = [
  "x-app-user-id",
  "x-actor-id",
  "x-auth-subject",
  "x-user-id",
  "x-capabilities",
  "x-scope",
  "x-authority-source",
  "x-department-id",
  "x-department-key",
] as const;

const MULTIPART_OVERHEAD_BYTES = 256 * 1024;
const ALLOWED_UPLOAD_FIELDS = new Set(["kind", "file"]);

export type AppearanceApiDependencies = {
  resolveSession: () => Promise<DirectEntrySessionResult>;
  repository: AppearanceRepository;
  storage?: BrandingStorage;
  invalidateCache?: () => void;
  revalidateLayout?: () => Promise<void> | void;
};

export type PublicBrandingAssetDependencies = {
  repository: AppearanceRepository;
  storage?: BrandingStorage;
};

type TrustedFullAdminActor = {
  auth_subject: string;
  app_user_id: string;
};

function appearanceError(
  code: AppearanceErrorCode,
  currentVersion?: number,
): Response {
  const status = appearanceHttpStatusForError(code);
  if (currentVersion !== undefined) {
    return noStoreJson({ ok: false, code, current_version: currentVersion }, status);
  }
  return failJson(code, status);
}

function appearanceOk<T>(data: T, status = 200): Response {
  return noStoreJson({ ok: true, data }, status);
}

function hasDisallowedAuthorityHeaders(request: Request): boolean {
  for (const headerName of DISALLOWED_AUTHORITY_HEADERS) {
    if (request.headers.get(headerName) !== null) {
      return true;
    }
  }
  return false;
}

async function defaultRevalidateLayout(): Promise<void> {
  try {
    const { revalidatePath } = await import("next/cache");
    revalidatePath("/", "layout");
  } catch {
    // Safe no-op in standalone Node test runners where Next static store is absent
  }
}

async function notifyAppearanceChanged(
  dependencies: AppearanceApiDependencies,
): Promise<void> {
  const invalidate = dependencies.invalidateCache ?? invalidateOrgAppearanceCache;
  invalidate();
  const revalidate = dependencies.revalidateLayout ?? defaultRevalidateLayout;
  try {
    await revalidate();
  } catch {
    // Cache invalidation already completed; layout revalidation must never break mutation response
  }
}

async function resolveVerifiedFullAdminActor(
  resolveSession: () => Promise<DirectEntrySessionResult>,
): Promise<
  | { ok: true; actor: TrustedFullAdminActor }
  | { ok: false; response: Response }
> {
  let session: DirectEntrySessionResult;
  try {
    session = await resolveSession();
  } catch {
    return { ok: false, response: appearanceError("APPEARANCE_UNAVAILABLE") };
  }

  if (!session.actor.ok) {
    if (session.actor.reason === "UNAUTHENTICATED") {
      return { ok: false, response: appearanceError("UNAUTHENTICATED") };
    }
    if (
      session.actor.reason === "ACTOR_MAPPING_MISSING" ||
      session.actor.reason === "ACTOR_DISABLED"
    ) {
      return { ok: false, response: appearanceError("ACTOR_NOT_AVAILABLE") };
    }
    return { ok: false, response: appearanceError("APPEARANCE_UNAVAILABLE") };
  }

  const actor = session.actor.actor;
  if (
    !actor ||
    !isAppearanceUuid(actor.auth_subject) ||
    !isAppearanceUuid(actor.app_user_id)
  ) {
    return { ok: false, response: appearanceError("ACTOR_NOT_AVAILABLE") };
  }

  if (!hasPairedFullAdminAuthority(actor)) {
    return { ok: false, response: appearanceError("FORBIDDEN") };
  }

  return {
    ok: true,
    actor: {
      auth_subject: actor.auth_subject.trim().toLowerCase(),
      app_user_id: actor.app_user_id.trim().toLowerCase(),
    },
  };
}

async function readBoundedJsonBody(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false; response: Response }> {
  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "application/json") {
    return { ok: false, response: appearanceError("CONTENT_TYPE_INVALID") };
  }

  const contentLength = request.headers.get("content-length");
  if (
    contentLength !== null &&
    (!/^\d+$/.test(contentLength.trim()) ||
      Number(contentLength.trim()) > APPEARANCE_JSON_MAX_BODY_BYTES)
  ) {
    return { ok: false, response: appearanceError("BODY_TOO_LARGE") };
  }

  if (!request.body) {
    return { ok: false, response: appearanceError("INVALID_JSON") };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalSize = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalSize += value.byteLength;
      if (totalSize > APPEARANCE_JSON_MAX_BODY_BYTES) {
        await reader.cancel();
        return { ok: false, response: appearanceError("BODY_TOO_LARGE") };
      }
      chunks.push(value);
    }

    const combined = new Uint8Array(totalSize);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }

    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(combined);
    const parsed: unknown = JSON.parse(decoded);
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, response: appearanceError("INVALID_JSON") };
  }
}

function errorResponseFromCaught(error: unknown): Response {
  if (error instanceof AppearanceValidationError) {
    return appearanceError(error.code);
  }
  return appearanceError("APPEARANCE_UNAVAILABLE");
}

function matchesIfNoneMatch(headerValue: string | null, quotedEtag: string): boolean {
  if (!headerValue) return false;
  const rawSha = quotedEtag.slice(1, -1);
  return headerValue
    .split(",")
    .map((part) => part.trim())
    .some((candidate) => {
      if (candidate === "*") return true;
      const normalized = candidate.startsWith("W/")
        ? candidate.slice(2).trim()
        : candidate;
      return normalized === quotedEtag || normalized === rawSha;
    });
}

// -----------------------------------------------------------------------------
// 1. GET /api/admin/settings/appearance
// -----------------------------------------------------------------------------
export async function handleGetAdminAppearance(
  request: Request,
  dependencies: AppearanceApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return appearanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const adminOutcome = await resolveVerifiedFullAdminActor(
    dependencies.resolveSession,
  );
  if (!adminOutcome.ok) return adminOutcome.response;

  const result = await dependencies.repository.getAdminSettings(
    adminOutcome.actor.app_user_id,
  );
  if (!result.ok) {
    return appearanceError(result.code, result.current_version);
  }
  return appearanceOk(result.data, 200);
}

// -----------------------------------------------------------------------------
// 2. POST /api/admin/settings/appearance/assets
// -----------------------------------------------------------------------------
export async function handleUploadBrandingAsset(
  request: Request,
  dependencies: AppearanceApiDependencies,
): Promise<Response> {
  if (!isSameOriginAuthRequest(request)) {
    return appearanceError("CSRF_REJECTED");
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return appearanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const adminOutcome = await resolveVerifiedFullAdminActor(
    dependencies.resolveSession,
  );
  if (!adminOutcome.ok) return adminOutcome.response;

  if (!dependencies.storage || !dependencies.storage.available()) {
    return appearanceError("BRANDING_STORAGE_UNAVAILABLE");
  }

  const contentType =
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (contentType !== "multipart/form-data") {
    return appearanceError("CONTENT_TYPE_INVALID");
  }

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null && /^\d+$/.test(declaredLength.trim())) {
    if (Number(declaredLength.trim()) > LOGO_MAX_BYTES + MULTIPART_OVERHEAD_BYTES) {
      return appearanceError("BRANDING_ASSET_TOO_LARGE");
    }
  }

  let formData: FormData;
  try {
    formData = await request.formData();
  } catch {
    return appearanceError("BRANDING_ASSET_INVALID");
  }

  const keyProbe: Record<string, true> = {};
  for (const key of formData.keys()) {
    keyProbe[key] = true;
  }
  if (containsForbiddenAuthorityKey(keyProbe)) {
    return appearanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }
  for (const key of Object.keys(keyProbe)) {
    if (!ALLOWED_UPLOAD_FIELDS.has(key)) {
      return appearanceError("APPEARANCE_VALIDATION_ERROR");
    }
  }

  const kindValues = formData.getAll("kind");
  if (kindValues.length !== 1 || typeof kindValues[0] !== "string") {
    return appearanceError("BRANDING_ASSET_INVALID");
  }
  const rawKind = kindValues[0].trim();
  if (rawKind !== "logo" && rawKind !== "favicon") {
    return appearanceError("BRANDING_ASSET_INVALID");
  }
  const kind: BrandingAssetKind = rawKind;

  const fileValues = formData.getAll("file");
  if (fileValues.length !== 1) {
    return appearanceError("BRANDING_ASSET_INVALID");
  }
  const fileEntry = fileValues[0];
  if (
    typeof fileEntry === "string" ||
    typeof (fileEntry as Blob).arrayBuffer !== "function"
  ) {
    return appearanceError("BRANDING_ASSET_INVALID");
  }

  const fileBlob = fileEntry as File;
  const maxAllowedBytes = kind === "logo" ? LOGO_MAX_BYTES : FAVICON_MAX_BYTES;
  if (typeof fileBlob.size === "number" && fileBlob.size > maxAllowedBytes) {
    return appearanceError("BRANDING_ASSET_TOO_LARGE");
  }

  try {
    const rawBytes = Buffer.from(await fileBlob.arrayBuffer());
    const sanitized = await sanitizeBrandingAsset({
      kind,
      bytes: rawBytes,
      fileName: typeof fileBlob.name === "string" ? fileBlob.name : null,
      declaredMimeType: typeof fileBlob.type === "string" ? fileBlob.type : null,
    });

    const assetId = randomUUID();
    const objectKey = dependencies.storage.buildObjectKey(
      kind,
      assetId,
      sanitized.mimeType,
    );

    await dependencies.storage.putAsset({
      objectKey,
      mimeType: sanitized.mimeType,
      bytes: sanitized.bytes,
    });

    const registered = await dependencies.repository.registerBrandingAsset({
      actorUserId: adminOutcome.actor.app_user_id,
      assetId,
      kind,
      objectKey,
      mimeType: sanitized.mimeType,
      byteSize: sanitized.byteSize,
      width: sanitized.width,
      height: sanitized.height,
      sha256: sanitized.sha256,
    });

    if (!registered.ok) {
      await dependencies.storage.deleteAsset(objectKey).catch(() => undefined);
      return appearanceError(registered.code, registered.current_version);
    }

    const payload: UploadedBrandingAsset = {
      assetId: registered.data.assetId,
      kind: registered.data.kind,
      mimeType: registered.data.mimeType,
      byteSize: registered.data.byteSize,
      width: registered.data.width,
      height: registered.data.height,
      sha256: registered.data.sha256,
      url: buildAdminBrandingAssetUrl(registered.data.assetId, registered.data.sha256),
    };

    return appearanceOk(payload, 201);
  } catch (error) {
    return errorResponseFromCaught(error);
  }
}

// -----------------------------------------------------------------------------
// 3. POST /api/admin/settings/appearance/branding
// -----------------------------------------------------------------------------
export async function handleMutateAdminBranding(
  request: Request,
  dependencies: AppearanceApiDependencies,
): Promise<Response> {
  if (!isSameOriginAuthRequest(request)) {
    return appearanceError("CSRF_REJECTED");
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return appearanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const adminOutcome = await resolveVerifiedFullAdminActor(
    dependencies.resolveSession,
  );
  if (!adminOutcome.ok) return adminOutcome.response;

  const bodyOutcome = await readBoundedJsonBody(request);
  if (!bodyOutcome.ok) return bodyOutcome.response;

  try {
    const parsed = validateBrandingMutationBody(bodyOutcome.value);
    const result =
      parsed.action === "apply"
        ? await dependencies.repository.saveBrandingRevision({
            actorUserId: adminOutcome.actor.app_user_id,
            expectedVersion: parsed.expected_version,
            brandName: parsed.brand_name,
            appTitle: parsed.app_title,
            logoAssetId: parsed.logo_asset_id,
            faviconAssetId: parsed.favicon_asset_id,
          })
        : await dependencies.repository.restoreBrandingRevision({
            actorUserId: adminOutcome.actor.app_user_id,
            expectedVersion: parsed.expected_version,
            targetRevisionId: parsed.target_revision_id,
          });

    if (!result.ok) {
      return appearanceError(result.code, result.current_version);
    }

    await notifyAppearanceChanged(dependencies);
    return appearanceOk(result.data, 200);
  } catch (error) {
    return errorResponseFromCaught(error);
  }
}

// -----------------------------------------------------------------------------
// 4. POST /api/admin/settings/appearance/theme
// -----------------------------------------------------------------------------
export async function handleMutateAdminTheme(
  request: Request,
  dependencies: AppearanceApiDependencies,
): Promise<Response> {
  if (!isSameOriginAuthRequest(request)) {
    return appearanceError("CSRF_REJECTED");
  }
  if (hasDisallowedAuthorityHeaders(request)) {
    return appearanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const adminOutcome = await resolveVerifiedFullAdminActor(
    dependencies.resolveSession,
  );
  if (!adminOutcome.ok) return adminOutcome.response;

  const bodyOutcome = await readBoundedJsonBody(request);
  if (!bodyOutcome.ok) return bodyOutcome.response;

  try {
    const parsed = validateSaveThemeSettingsBody(bodyOutcome.value);
    const result = await dependencies.repository.saveThemeSettings({
      actorUserId: adminOutcome.actor.app_user_id,
      expectedVersion: parsed.expected_version,
      defaultThemeId: parsed.default_theme_id,
      enabledThemeIds: parsed.enabled_theme_ids,
      allowUserThemeOverride: parsed.allow_user_theme_override,
    });

    if (!result.ok) {
      return appearanceError(result.code, result.current_version);
    }

    await notifyAppearanceChanged(dependencies);
    return appearanceOk(result.data, 200);
  } catch (error) {
    return errorResponseFromCaught(error);
  }
}

// -----------------------------------------------------------------------------
// 5. GET /api/admin/settings/appearance/assets/[assetId] (Full Admin draft/history)
// -----------------------------------------------------------------------------
export async function handleGetAdminBrandingAsset(
  request: Request,
  assetId: string,
  dependencies: AppearanceApiDependencies,
): Promise<Response> {
  if (hasDisallowedAuthorityHeaders(request)) {
    return appearanceError("CLIENT_AUTHORITY_FIELD_FORBIDDEN");
  }

  const adminOutcome = await resolveVerifiedFullAdminActor(
    dependencies.resolveSession,
  );
  if (!adminOutcome.ok) return adminOutcome.response;

  if (!isAppearanceUuid(assetId)) {
    return appearanceError("BRANDING_ASSET_NOT_FOUND");
  }

  const assetOutcome = await dependencies.repository.getAdminBrandingAsset(
    adminOutcome.actor.app_user_id,
    assetId.trim().toLowerCase(),
  );
  if (!assetOutcome.ok) {
    return appearanceError(assetOutcome.code);
  }
  if (!assetOutcome.data) {
    return appearanceError("BRANDING_ASSET_NOT_FOUND");
  }

  if (!dependencies.storage || !dependencies.storage.available()) {
    return appearanceError("BRANDING_STORAGE_UNAVAILABLE");
  }

  const asset = assetOutcome.data;
  try {
    const stored = await dependencies.storage.getAsset(asset.objectKey);
    if (!stored) {
      return appearanceError("BRANDING_ASSET_NOT_FOUND");
    }

    const digest = createHash("sha256").update(stored.bytes).digest("hex");
    if (digest !== asset.sha256) {
      return appearanceError("BRANDING_STORAGE_UNAVAILABLE");
    }

    return new Response(Buffer.from(stored.bytes), {
      status: 200,
      headers: {
        "Content-Type": asset.mimeType,
        "Content-Length": String(stored.bytes.byteLength),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
      },
    });
  } catch (error) {
    return errorResponseFromCaught(error);
  }
}

// -----------------------------------------------------------------------------
// 6. GET /api/branding/assets/[assetId] (Published active branding asset only)
// -----------------------------------------------------------------------------
export async function handleGetPublicBrandingAsset(
  request: Request,
  assetId: string,
  dependencies: PublicBrandingAssetDependencies,
): Promise<Response> {
  if (!isAppearanceUuid(assetId)) {
    return appearanceError("BRANDING_ASSET_NOT_FOUND");
  }

  const assetOutcome = await dependencies.repository.getBrandingAsset(
    assetId.trim().toLowerCase(),
  );
  if (!assetOutcome.ok) {
    return appearanceError(assetOutcome.code);
  }
  if (!assetOutcome.data) {
    return appearanceError("BRANDING_ASSET_NOT_FOUND");
  }

  const asset = assetOutcome.data;
  const etag = `"${asset.sha256}"`;
  const commonHeaders = {
    ETag: etag,
    "Cache-Control": "public, max-age=300, must-revalidate",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  };

  if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
    return new Response(null, {
      status: 304,
      headers: commonHeaders,
    });
  }

  if (!dependencies.storage || !dependencies.storage.available()) {
    return appearanceError("BRANDING_STORAGE_UNAVAILABLE");
  }

  try {
    const stored = await dependencies.storage.getAsset(asset.objectKey);
    if (!stored) {
      return appearanceError("BRANDING_ASSET_NOT_FOUND");
    }

    const digest = createHash("sha256").update(stored.bytes).digest("hex");
    if (digest !== asset.sha256) {
      return appearanceError("BRANDING_STORAGE_UNAVAILABLE");
    }

    return new Response(Buffer.from(stored.bytes), {
      status: 200,
      headers: {
        ...commonHeaders,
        "Content-Type": asset.mimeType,
        "Content-Length": String(stored.bytes.byteLength),
      },
    });
  } catch (error) {
    return errorResponseFromCaught(error);
  }
}
