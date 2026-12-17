import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import sharp from "sharp";

import {
  handleDeleteSkinPackage,
  handleGetAdminAppearance,
  handleGetAdminBrandingAsset,
  handleGetPublicBrandingAsset,
  handleGetUserAppearancePreferences,
  handleInstallSkinPackage,
  handleMutateAdminBranding,
  handleMutateAdminTheme,
  handlePutUserAppearancePreferences,
  handleUploadBrandingAsset,
} from "./appearance-api.ts";
import { createBrandingStorage } from "./branding-storage.ts";
import {
  DEFAULT_BI_APP_TITLE,
  DEFAULT_BI_BRAND_NAME,
  DEFAULT_BI_COMPANY_LEGAL_NAME,
  DEFAULT_BI_FAVICON_SRC,
  DEFAULT_BI_LOGO_SRC,
  DEFAULT_BI_SHORT_NAME,
  DEFAULT_BI_SUPPORT_HOTLINE,
  DEFAULT_ORG_BRANDING_IDENTITY,
  DEFAULT_PUBLIC_ORG_APPEARANCE,
  formatHotlineHref,
  resolveBrandingIdentity,
} from "./contract.ts";
import { createServiceAppearanceRepository } from "./repository.ts";
import {
  getPublicOrgAppearance,
  invalidateOrgAppearanceCache,
} from "./server-appearance.ts";

const ORIGIN = "https://bi.hrpartner.vn";
const FOREIGN_ORIGIN = "https://evil.example";
const ADMIN_AUTH_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_APP_ID = "22222222-2222-4222-8222-222222222222";
const HR_AUTH_ID = "33333333-3333-4333-8333-333333333333";
const HR_APP_ID = "44444444-4444-4444-8444-444444444444";

async function createAppearanceDb() {
  const db = new PGlite();
  await db.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
      if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
      if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
    end $$;
    create schema if not exists auth;
    create table if not exists auth.users (
      id uuid primary key,
      email text,
      raw_user_meta_data jsonb default '{}'::jsonb
    );
  `);
  const migrationDir = path.resolve("supabase/migrations");
  const names = (await readdir(migrationDir))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const name of names) {
    await db.exec(await readFile(path.join(migrationDir, name), "utf8"));
  }

  // Seed Full Admin (SYSTEM_ADMIN) and non-Full-Admin (HR_CATALOG_OPERATOR)
  await db.query(`insert into auth.users (id, email) values ($1::uuid, 'admin@hrpartner.local'), ($2::uuid, 'hr@hrpartner.local')`, [
    ADMIN_AUTH_ID,
    HR_AUTH_ID,
  ]);
  await db.query(
    `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed)
     values ($1::uuid, $2::uuid, 'System Owner', true, true),
            ($3::uuid, $4::uuid, 'HR Operator', true, true)`,
    [ADMIN_APP_ID, ADMIN_AUTH_ID, HR_APP_ID, HR_AUTH_ID],
  );
  await db.query(
    `insert into public.authz_user_group_members (group_id, app_user_id, reason)
     select g.group_id, $1::uuid, 'api test admin' from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'
     union all
     select g.group_id, $2::uuid, 'api test hr' from public.authz_user_groups g where g.code = 'HR_CATALOG_OPERATOR'`,
    [ADMIN_APP_ID, HR_APP_ID],
  );

  return db;
}

function makePgliteRpc(db) {
  return async (name, args) => {
    try {
      let query;
      let params = [];
      switch (name) {
        case "org_appearance_get_public_v1":
          query = "select public.org_appearance_get_public_v1() as res";
          break;
        case "org_branding_get_asset_v1":
          query = "select public.org_branding_get_asset_v1($1::uuid) as res";
          params = [args.p_asset_id];
          break;
        case "org_branding_get_admin_asset_v1":
          query = "select public.org_branding_get_admin_asset_v1($1::uuid, $2::uuid) as res";
          params = [args.p_actor_user_id, args.p_asset_id];
          break;
        case "org_appearance_admin_get_v1":
          query = "select public.org_appearance_admin_get_v1($1::uuid) as res";
          params = [args.p_actor_user_id];
          break;
        case "org_branding_register_asset_v1":
          query =
            "select public.org_branding_register_asset_v1($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::integer, $7::integer, $8::integer, $9::text) as res";
          params = [
            args.p_actor_user_id,
            args.p_asset_id,
            args.p_kind,
            args.p_object_key,
            args.p_mime_type,
            args.p_byte_size,
            args.p_width,
            args.p_height,
            args.p_sha256,
          ];
          break;
        case "org_branding_save_revision_v2":
          query =
            "select public.org_branding_save_revision_v2($1::uuid, $2::integer, $3::text, $4::text, $5::uuid, $6::uuid, $7::text, $8::text, $9::text) as res";
          params = [
            args.p_actor_user_id,
            args.p_expected_version,
            args.p_brand_name,
            args.p_app_title,
            args.p_logo_asset_id,
            args.p_favicon_asset_id,
            args.p_short_name,
            args.p_company_legal_name,
            args.p_support_hotline,
          ];
          break;
        case "org_branding_save_revision_v1":
          query =
            "select public.org_branding_save_revision_v1($1::uuid, $2::integer, $3::text, $4::text, $5::uuid, $6::uuid) as res";
          params = [
            args.p_actor_user_id,
            args.p_expected_version,
            args.p_brand_name,
            args.p_app_title,
            args.p_logo_asset_id,
            args.p_favicon_asset_id,
          ];
          break;
        case "branding_revisions_before_v1":
          query = "select public.branding_revisions_before_v1($1::uuid, $2::text, $3::integer) as res";
          params = [args.p_actor_user_id, args.p_scope, args.p_before_revision_number];
          break;
        case "org_branding_delete_revision_v1":
          query = "select public.org_branding_delete_revision_v1($1::uuid, $2::integer, $3::uuid) as res";
          params = [args.p_actor_user_id, args.p_expected_version, args.p_target_revision_id];
          break;
        case "org_branding_restore_revision_v1":
          query =
            "select public.org_branding_restore_revision_v1($1::uuid, $2::integer, $3::uuid) as res";
          params = [
            args.p_actor_user_id,
            args.p_expected_version,
            args.p_target_revision_id,
          ];
          break;
        case "org_theme_settings_save_v1":
          query =
            "select public.org_theme_settings_save_v1($1::uuid, $2::integer, $3::text, $4::text[], $5::boolean) as res";
          params = [
            args.p_actor_user_id,
            args.p_expected_version,
            args.p_default_theme_id,
            args.p_enabled_theme_ids,
            args.p_allow_user_theme_override,
          ];
          break;
        case "org_theme_layout_settings_save_v3":
          query =
            "select public.org_theme_layout_settings_save_v3($1::uuid, $2::integer, $3::text, $4::text, $5::text[], $6::boolean, $7::boolean) as res";
          params = [
            args.p_actor_user_id,
            args.p_expected_version,
            args.p_layout_id,
            args.p_default_theme_id,
            args.p_enabled_theme_ids,
            args.p_allow_user_theme_override,
            args.p_allow_user_layout_override,
          ];
          break;
        case "org_theme_layout_settings_save_v2":
          query =
            "select public.org_theme_layout_settings_save_v2($1::uuid, $2::integer, $3::text, $4::text, $5::text[], $6::boolean) as res";
          params = [
            args.p_actor_user_id,
            args.p_expected_version,
            args.p_layout_id,
            args.p_default_theme_id,
            args.p_enabled_theme_ids,
            args.p_allow_user_theme_override,
          ];
          break;
        case "org_skin_package_install_v1":
          query =
            "select public.org_skin_package_install_v1($1::uuid, $2::text, $3::integer, $4::text, $5::text[], $6::jsonb, $7::uuid) as res";
          params = [
            args.p_actor_user_id,
            args.p_skin_id,
            args.p_schema_version,
            args.p_name,
            args.p_supported_layouts,
            JSON.stringify(args.p_manifest_json),
            args.p_background_asset_id,
          ];
          break;
        case "org_skin_package_delete_v1":
          query =
            "select public.org_skin_package_delete_v1($1::uuid, $2::integer, $3::text) as res";
          params = [
            args.p_actor_user_id,
            args.p_expected_theme_version,
            args.p_skin_id,
          ];
          break;
        case "user_appearance_preferences_get_v1":
          query =
            "select public.user_appearance_preferences_get_v1($1::uuid, $2::uuid) as res";
          params = [args.p_auth_subject, args.p_app_user_id];
          break;
        case "user_appearance_preferences_save_v1":
          query =
            "select public.user_appearance_preferences_save_v1($1::uuid, $2::uuid, $3::text, $4::text, $5::text, $6::text[]) as res";
          params = [
            args.p_auth_subject,
            args.p_app_user_id,
            args.p_layout_preference,
            args.p_color_mode_preference,
            args.p_theme_id,
            args.p_hidden_theme_ids,
          ];
          break;
        default:
          throw new Error(`Unknown RPC ${name}`);
      }
      const { rows } = await db.query(query, params);
      return { data: rows[0]?.res ?? null, error: null };
    } catch (error) {
      return {
        data: null,
        error: {
          code: error?.code ?? null,
          message: error?.message ?? String(error),
        },
      };
    }
  };
}

function makeInMemoryStorage() {
  const store = new Map();
  const client = {
    async send(cmd) {
      const name = cmd?.constructor?.name;
      if (name === "PutObjectCommand") {
        store.set(cmd.input.Key, {
          bytes: Buffer.from(cmd.input.Body),
          contentType: cmd.input.ContentType,
          contentLength: cmd.input.ContentLength,
        });
        return {};
      }
      if (name === "GetObjectCommand") {
        const entry = store.get(cmd.input.Key);
        if (!entry) {
          const err = new Error("NoSuchKey");
          err.name = "NoSuchKey";
          throw err;
        }
        return {
          ContentType: entry.contentType,
          ContentLength: entry.contentLength,
          Body: {
            async transformToByteArray() {
              return new Uint8Array(entry.bytes);
            },
          },
        };
      }
      if (name === "DeleteObjectCommand") {
        store.delete(cmd.input.Key);
        return {};
      }
      throw new Error(`Unexpected S3 command: ${name}`);
    },
  };

  return {
    store,
    storage: createBrandingStorage(
      {},
      {
        config: {
          provider: "cloudflare_r2",
          accountId: "b".repeat(32),
          endpoint: "https://example.r2.cloudflarestorage.com",
          region: "auto",
          forcePathStyle: false,
          bucket: "hrp-bi-preview",
          accessKeyId: "testaccesskey1234",
          secretAccessKey: "testsecretkey123456",
          environment: "preview",
        },
        client,
      },
    ),
  };
}

function makeRequest(pathname, options = {}) {
  const {
    method = "GET",
    origin = ORIGIN,
    host = "bi.hrpartner.vn",
    headers = {},
    body,
    json,
  } = options;

  const h = new Headers(headers);
  if (host && !h.has("host")) h.set("host", host);
  if (origin !== null && method !== "GET" && !h.has("origin")) {
    h.set("origin", origin);
  }
  let finalBody = body;
  if (json !== undefined) {
    finalBody = JSON.stringify(json);
    if (!h.has("content-type")) h.set("content-type", "application/json");
  }

  return new Request(`${ORIGIN}${pathname}`, {
    method,
    headers: h,
    body: finalBody,
  });
}

function fullAdminSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: ADMIN_AUTH_ID,
        app_user_id: ADMIN_APP_ID,
        display_name: "System Owner",
        enabled: true,
        capabilities: ["entry_admin", "recruiter_master_manage", "team_master_manage"],
        scopes: [{ kind: "all", reference: "all", valid_from: "2026-01-01", valid_to: null }],
        effective_grants: [
          { capability: "entry_admin", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
          { capability: "recruiter_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
          { capability: "team_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
        ],
      },
    },
  });
}

function nonFullAdminHrSession() {
  return async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: HR_AUTH_ID,
        app_user_id: HR_APP_ID,
        display_name: "HR Operator",
        enabled: true,
        capabilities: ["recruiter_master_manage", "team_master_manage"],
        scopes: [{ kind: "all", reference: "all", valid_from: "2026-01-01", valid_to: null }],
        effective_grants: [
          { capability: "recruiter_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
          { capability: "team_master_manage", scope_kind: "ALL", scope_id: null, source_type: "ROLE_BUNDLE", source_id: null },
        ],
      },
    },
  });
}

function unauthenticatedSession() {
  return async () => ({
    actor: { ok: false, reason: "UNAUTHENTICATED" },
  });
}

function revokedSession() {
  return async () => ({
    actor: { ok: false, reason: "ACTOR_DISABLED" },
  });
}

test("appearance admin API enforces auth, Full Admin paired authority, CSRF, and header hygiene", async () => {
  const db = await createAppearanceDb();
  const repository = createServiceAppearanceRepository(makePgliteRpc(db));

  // 1. Unauthenticated -> 401
  const res401 = await handleGetAdminAppearance(makeRequest("/api/admin/settings/appearance"), {
    resolveSession: unauthenticatedSession(),
    repository,
  });
  assert.equal(res401.status, 401);

  // 2. Non-Full-Admin (HRP / BoD without full paired admin caps) -> 403 FORBIDDEN
  const res403Hr = await handleGetAdminAppearance(makeRequest("/api/admin/settings/appearance"), {
    resolveSession: nonFullAdminHrSession(),
    repository,
  });
  assert.equal(res403Hr.status, 403);
  assert.equal((await res403Hr.json()).code, "FORBIDDEN");

  // 3. Revoked / disabled admin -> 403 ACTOR_NOT_AVAILABLE
  const resRevoked = await handleGetAdminAppearance(makeRequest("/api/admin/settings/appearance"), {
    resolveSession: revokedSession(),
    repository,
  });
  assert.equal(resRevoked.status, 403);
  assert.equal((await resRevoked.json()).code, "ACTOR_NOT_AVAILABLE");

  // 4. Disallowed authority headers rejected -> 400
  const resHeader = await handleGetAdminAppearance(
    makeRequest("/api/admin/settings/appearance", {
      headers: { "x-app-user-id": ADMIN_APP_ID },
    }),
    { resolveSession: fullAdminSession(), repository },
  );
  assert.equal(resHeader.status, 400);
  assert.equal((await resHeader.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // 5. Foreign origin on POST mutations -> 403 CSRF_REJECTED
  const resCsrf = await handleMutateAdminTheme(
    makeRequest("/api/admin/settings/appearance/theme", {
      method: "POST",
      origin: FOREIGN_ORIGIN,
      json: {
        expected_version: 1,
        default_theme_id: "royal-navy",
        enabled_theme_ids: ["royal-navy"],
        allow_user_theme_override: false,
      },
    }),
    { resolveSession: fullAdminSession(), repository },
  );
  assert.equal(resCsrf.status, 403);
  assert.equal((await resCsrf.json()).code, "CSRF_REJECTED");

  // 6. Live Full Admin GET succeeds with defaults
  const resOk = await handleGetAdminAppearance(makeRequest("/api/admin/settings/appearance"), {
    resolveSession: fullAdminSession(),
    repository,
  });
  assert.equal(resOk.status, 200);
  const body = await resOk.json();
  assert.equal(body.ok, true);
  assert.equal(body.data.branding.brandName, DEFAULT_BI_BRAND_NAME);
  assert.equal(body.data.branding.appTitle, DEFAULT_BI_APP_TITLE);
  assert.equal(body.data.branding.logoUrl, DEFAULT_BI_LOGO_SRC);
  assert.equal(body.data.branding.faviconUrl, DEFAULT_BI_FAVICON_SRC);
  assert.equal(body.data.revisions.length, 1);
});

test("branding upload, apply, restore, theme save, 409 conflicts, cache invalidation, and public asset streaming", async () => {
  const db = await createAppearanceDb();
  const repository = createServiceAppearanceRepository(makePgliteRpc(db));
  const { storage } = makeInMemoryStorage();

  let invalidatedCount = 0;
  let revalidatedCount = 0;
  const deps = {
    resolveSession: fullAdminSession(),
    repository,
    storage,
    invalidateCache: () => {
      invalidatedCount += 1;
    },
    revalidateLayout: () => {
      revalidatedCount += 1;
    },
  };

  // 1. Upload PNG logo
  const pngBuffer = await sharp({
    create: {
      width: 160,
      height: 40,
      channels: 4,
      background: { r: 7, g: 56, b: 205, alpha: 1 },
    },
  })
    .png()
    .toBuffer();

  const logoForm = new FormData();
  logoForm.set("kind", "logo");
  logoForm.set(
    "file",
    new File([pngBuffer], "corp-logo.png", { type: "image/png" }),
  );

  const uploadRes = await handleUploadBrandingAsset(
    makeRequest("/api/admin/settings/appearance/assets", {
      method: "POST",
      body: logoForm,
    }),
    deps,
  );
  assert.equal(uploadRes.status, 201);
  const uploadedLogo = (await uploadRes.json()).data;
  assert.equal(uploadedLogo.kind, "logo");
  assert.equal(uploadedLogo.width, 160);
  assert.equal(uploadedLogo.height, 40);
  assert.ok(
    uploadedLogo.url.startsWith(`/api/admin/settings/appearance/assets/${uploadedLogo.assetId}?v=`),
    `upload must return admin-gated URL, got ${uploadedLogo.url}`,
  );

  // 1b. Draft asset MUST return 404 publicly before apply, 401/403 to non-admins, and 200 private no-store to Full Admin
  const draftPublicRes = await handleGetPublicBrandingAsset(
    makeRequest(`/api/branding/assets/${uploadedLogo.assetId}`),
    uploadedLogo.assetId,
    { repository, storage },
  );
  assert.equal(draftPublicRes.status, 404);

  const draftAdmin401 = await handleGetAdminBrandingAsset(
    makeRequest(`/api/admin/settings/appearance/assets/${uploadedLogo.assetId}`),
    uploadedLogo.assetId,
    { resolveSession: unauthenticatedSession(), repository, storage },
  );
  assert.equal(draftAdmin401.status, 401);

  const draftAdmin403 = await handleGetAdminBrandingAsset(
    makeRequest(`/api/admin/settings/appearance/assets/${uploadedLogo.assetId}`),
    uploadedLogo.assetId,
    { resolveSession: nonFullAdminHrSession(), repository, storage },
  );
  assert.equal(draftAdmin403.status, 403);

  const draftAdminRevoked = await handleGetAdminBrandingAsset(
    makeRequest(`/api/admin/settings/appearance/assets/${uploadedLogo.assetId}`),
    uploadedLogo.assetId,
    { resolveSession: revokedSession(), repository, storage },
  );
  assert.equal(draftAdminRevoked.status, 403);

  const draftAdminOk = await handleGetAdminBrandingAsset(
    makeRequest(`/api/admin/settings/appearance/assets/${uploadedLogo.assetId}`),
    uploadedLogo.assetId,
    deps,
  );
  assert.equal(draftAdminOk.status, 200);
  assert.equal(draftAdminOk.headers.get("cache-control"), "private, no-store");
  assert.equal(draftAdminOk.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    draftAdminOk.headers.get("content-security-policy"),
    "default-src 'none'; sandbox",
  );
  assert.ok((await draftAdminOk.arrayBuffer()).byteLength > 0);

  // 2. Apply branding -> 200, invalidates cache & revalidates layout
  const applyRes = await handleMutateAdminBranding(
    makeRequest("/api/admin/settings/appearance/branding", {
      method: "POST",
      json: {
        action: "apply",
        expected_version: 1,
        brand_name: "PartnerX BI",
        app_title: "PartnerX Analytics",
        logo_asset_id: uploadedLogo.assetId,
        favicon_asset_id: null,
      },
    }),
    deps,
  );
  assert.equal(applyRes.status, 200);
  const applied = (await applyRes.json()).data;
  assert.equal(applied.branding.brandName, "PartnerX BI");
  assert.equal(applied.branding.version, 2);
  assert.ok(applied.branding.logoUrl.startsWith(`/api/branding/assets/${uploadedLogo.assetId}?v=`));
  assert.ok(
    applied.revisions[0].logoUrl.startsWith(
      `/api/admin/settings/appearance/assets/${uploadedLogo.assetId}?v=`,
    ),
  );
  assert.equal(applied.theme.version, 1);
  assert.equal(invalidatedCount, 1);
  assert.equal(revalidatedCount, 1);

  // 2b. Public asset streaming works once published (with short max-age + ETag + 304)
  const assetGetRes = await handleGetPublicBrandingAsset(
    makeRequest(`/api/branding/assets/${uploadedLogo.assetId}`),
    uploadedLogo.assetId,
    { repository, storage },
  );
  assert.equal(assetGetRes.status, 200);
  assert.equal(assetGetRes.headers.get("content-type"), "image/png");
  assert.equal(
    assetGetRes.headers.get("cache-control"),
    "public, max-age=300, must-revalidate",
  );
  assert.equal(assetGetRes.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    assetGetRes.headers.get("content-security-policy"),
    "default-src 'none'; sandbox",
  );
  assert.equal(assetGetRes.headers.get("etag"), `"${uploadedLogo.sha256}"`);
  assert.ok((await assetGetRes.arrayBuffer()).byteLength > 0);

  const asset304Res = await handleGetPublicBrandingAsset(
    makeRequest(`/api/branding/assets/${uploadedLogo.assetId}`, {
      headers: { "if-none-match": `"${uploadedLogo.sha256}"` },
    }),
    uploadedLogo.assetId,
    { repository, storage },
  );
  assert.equal(asset304Res.status, 304);

  // 3. Stale branding version -> 409 with current_version
  const conflictBrandingRes = await handleMutateAdminBranding(
    makeRequest("/api/admin/settings/appearance/branding", {
      method: "POST",
      json: {
        action: "apply",
        expected_version: 1,
        brand_name: "Race",
        app_title: "Race",
        logo_asset_id: null,
        favicon_asset_id: null,
      },
    }),
    deps,
  );
  assert.equal(conflictBrandingRes.status, 409);
  const conflictBranding = await conflictBrandingRes.json();
  assert.equal(conflictBranding.code, "ORG_BRANDING_VERSION_CONFLICT");
  assert.equal(conflictBranding.current_version, 2);

  // 4. Save theme -> 200, branding untouched
  const themeRes = await handleMutateAdminTheme(
    makeRequest("/api/admin/settings/appearance/theme", {
      method: "POST",
      json: {
        expected_version: 1,
        default_theme_id: "emerald-growth",
        enabled_theme_ids: ["emerald-growth", "hr-partner"],
        allow_user_theme_override: false,
      },
    }),
    deps,
  );
  assert.equal(themeRes.status, 200);
  const savedTheme = (await themeRes.json()).data;
  assert.equal(savedTheme.theme.defaultThemeId, "emerald-growth");
  assert.equal(savedTheme.theme.allowUserThemeOverride, false);
  assert.equal(savedTheme.theme.version, 2);
  assert.equal(savedTheme.branding.version, 2);
  assert.equal(invalidatedCount, 2);
  assert.equal(revalidatedCount, 2);

  // 5. Stale theme version -> 409 with current_version
  const conflictThemeRes = await handleMutateAdminTheme(
    makeRequest("/api/admin/settings/appearance/theme", {
      method: "POST",
      json: {
        expected_version: 1,
        default_theme_id: "hr-partner",
        enabled_theme_ids: ["hr-partner"],
        allow_user_theme_override: true,
      },
    }),
    deps,
  );
  assert.equal(conflictThemeRes.status, 409);
  const conflictTheme = await conflictThemeRes.json();
  assert.equal(conflictTheme.code, "ORG_THEME_VERSION_CONFLICT");
  assert.equal(conflictTheme.current_version, 2);

  // 6. Restore Revision #1 -> 200, theme untouched
  const rev1Id = applied.revisions.find((r) => r.revisionNumber === 1).revisionId;
  const restoreRes = await handleMutateAdminBranding(
    makeRequest("/api/admin/settings/appearance/branding", {
      method: "POST",
      json: {
        action: "restore",
        expected_version: 2,
        target_revision_id: rev1Id,
      },
    }),
    deps,
  );
  assert.equal(restoreRes.status, 200);
  const restored = (await restoreRes.json()).data;
  assert.equal(restored.branding.brandName, DEFAULT_BI_BRAND_NAME);
  assert.equal(restored.branding.logoUrl, DEFAULT_BI_LOGO_SRC);
  assert.equal(restored.branding.version, 3);
  assert.equal(restored.theme.version, 2);
  assert.equal(restored.theme.defaultThemeId, "emerald-growth");

  // 7. After restoring Revision #1, the unpublished historical logo returns 404 publicly
  //    while remaining readable on the Full-Admin asset endpoint
  const unpublishedPublicRes = await handleGetPublicBrandingAsset(
    makeRequest(`/api/branding/assets/${uploadedLogo.assetId}`),
    uploadedLogo.assetId,
    { repository, storage },
  );
  assert.equal(unpublishedPublicRes.status, 404);

  const historicalAdminRes = await handleGetAdminBrandingAsset(
    makeRequest(`/api/admin/settings/appearance/assets/${uploadedLogo.assetId}`),
    uploadedLogo.assetId,
    deps,
  );
  assert.equal(historicalAdminRes.status, 200);
  assert.equal(historicalAdminRes.headers.get("cache-control"), "private, no-store");

  const asset404Res = await handleGetPublicBrandingAsset(
    makeRequest("/api/branding/assets/not-a-uuid"),
    "not-a-uuid",
    { repository, storage },
  );
  assert.equal(asset404Res.status, 404);

  const olderRes = await handleGetAdminAppearance(
    makeRequest("/api/admin/settings/appearance?before_revision_number=3"),
    deps,
  );
  assert.equal(olderRes.status, 200);
  const older = (await olderRes.json()).data;
  assert.equal(older.branding.revisionNumber, restored.branding.revisionNumber);
  assert.deepEqual(older.revisions.map((revision) => revision.revisionNumber), [2, 1]);
  const invalidHistoryRes = await handleGetAdminAppearance(
    makeRequest("/api/admin/settings/appearance?before_revision_number=2.5"),
    deps,
  );
  assert.equal(invalidHistoryRes.status, 400);

  const deleteRevision = (targetRevisionId, expectedVersion, dependencies = deps) =>
    handleMutateAdminBranding(
      makeRequest("/api/admin/settings/appearance/branding", {
        method: "POST",
        json: {
          action: "delete",
          expected_version: expectedVersion,
          target_revision_id: targetRevisionId,
        },
      }),
      dependencies,
    );

  const activeRevisionId = restored.revisions[0].revisionId;
  const activeDelete = await deleteRevision(activeRevisionId, 3);
  assert.equal(activeDelete.status, 409);
  assert.equal((await activeDelete.json()).code, "BRANDING_REVISION_ACTIVE");
  const staleDelete = await deleteRevision(rev1Id, 2);
  assert.equal(staleDelete.status, 409);
  assert.equal((await staleDelete.json()).code, "ORG_BRANDING_VERSION_CONFLICT");
  const deniedDelete = await deleteRevision(rev1Id, 3, {
    ...deps,
    resolveSession: nonFullAdminHrSession(),
  });
  assert.equal(deniedDelete.status, 403);

  const deletedRes = await deleteRevision(rev1Id, 3);
  assert.equal(deletedRes.status, 200);
  const { data: afterDelete } = await deletedRes.json();
  assert.equal(afterDelete.revisions[0].revisionId, activeRevisionId);
  assert.equal(afterDelete.branding.version, 4);
  assert.deepEqual(afterDelete.revisions.map((revision) => revision.revisionNumber), [3, 2]);
  assert.equal(afterDelete.revisions[0].sourceRevisionId, null);
  assert.equal((await deleteRevision(rev1Id, 4)).status, 404);
  assert.deepEqual(afterDelete.theme, restored.theme);
});

test("server-appearance caches for 5s, invalidates immediately, and falls back safely", async () => {
  invalidateOrgAppearanceCache();

  // Missing env / uninitialized fallback
  const fallback = await getPublicOrgAppearance({
    loadFromRepository: async () => {
      throw new Error("DB down");
    },
  });
  assert.deepEqual(fallback, DEFAULT_PUBLIC_ORG_APPEARANCE);

  let fakeNow = 10_000;
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return {
      ...DEFAULT_PUBLIC_ORG_APPEARANCE,
      branding: {
        ...DEFAULT_PUBLIC_ORG_APPEARANCE.branding,
        brandName: `Brand-${calls}`,
      },
    };
  };

  const first = await getPublicOrgAppearance({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(first.branding.brandName, "Brand-1");
  assert.equal(calls, 1);

  fakeNow += 4_999;
  const cached = await getPublicOrgAppearance({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(cached.branding.brandName, "Brand-1");
  assert.equal(calls, 1);

  fakeNow += 1;
  const expired = await getPublicOrgAppearance({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(expired.branding.brandName, "Brand-2");
  assert.equal(calls, 2);

  invalidateOrgAppearanceCache();
  assert.equal(
    globalThis[Symbol.for("mini-bi.org-appearance-cache.v1")]?.cachedEntry,
    null,
  );
  const invalidated = await getPublicOrgAppearance({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(invalidated.branding.brandName, "Brand-3");
  assert.equal(calls, 3);
  assert.equal(
    globalThis[Symbol.for("mini-bi.org-appearance-cache.v1")]?.cachedEntry?.value
      ?.branding?.brandName,
    "Brand-3",
  );

  invalidateOrgAppearanceCache();
});

function makeTestSkinManifest(overrides = {}) {
  return {
    schemaVersion: 1,
    id: "sidebar-emerald",
    name: "Sidebar Emerald",
    supportedLayouts: ["sidebar"],
    tokens: {
      light: {
        bg: "#f8fafc",
        fg: "#0f172a",
        surface: "#ffffff",
        muted: "#475569",
        border: "#cbd5e1",
        primary: "#047857",
        secondary: "#0f766e",
        accent: "#2563eb",
        ring: "#047857",
        tooltip: "#ffffff",
        onPrimary: "#ffffff",
        chart: [
          "#059669",
          "#0d9488",
          "#2563eb",
          "#65a30d",
          "#7c3aed",
          "#ca8a04",
          "#dc2626",
          "#475569",
        ],
      },
      dark: {
        bg: "#0b1220",
        fg: "#e2e8f0",
        surface: "#0f172a",
        muted: "#94a3b8",
        border: "#1e293b",
        primary: "#34d399",
        secondary: "#2dd4bf",
        accent: "#60a5fa",
        ring: "#34d399",
        tooltip: "#1e293b",
        onPrimary: "#0f172a",
        chart: [
          "#34d399",
          "#2dd4bf",
          "#60a5fa",
          "#a3e635",
          "#c084fc",
          "#fbbf24",
          "#fb7185",
          "#94a3b8",
        ],
      },
    },
    ...overrides,
  };
}

test("skin_raster upload, validateOnly, install, layout+theme save, public URL visibility, and delete API", async () => {
  const db = await createAppearanceDb();
  const repository = createServiceAppearanceRepository(makePgliteRpc(db));
  const { storage } = makeInMemoryStorage();

  let invalidatedCount = 0;
  const deps = {
    resolveSession: fullAdminSession(),
    repository,
    storage,
    invalidateCache: () => {
      invalidatedCount += 1;
    },
    revalidateLayout: () => {},
  };

  // 1. Upload skin_raster WebP
  const rasterBuffer = await sharp({
    create: {
      width: 320,
      height: 180,
      channels: 4,
      background: { r: 4, g: 120, b: 87, alpha: 1 },
    },
  })
    .webp()
    .toBuffer();

  const rasterForm = new FormData();
  rasterForm.set("kind", "skin_raster");
  rasterForm.set(
    "file",
    new File([rasterBuffer], "skin-bg.webp", { type: "image/webp" }),
  );
  const uploadRasterRes = await handleUploadBrandingAsset(
    makeRequest("/api/admin/settings/appearance/assets", {
      method: "POST",
      body: rasterForm,
    }),
    deps,
  );
  assert.equal(uploadRasterRes.status, 201);
  const uploadedRaster = (await uploadRasterRes.json()).data;
  assert.equal(uploadedRaster.kind, "skin_raster");

  // 2. validateOnly=true with non-existent backgroundAssetId -> 404
  const validateMissingAsset = await handleInstallSkinPackage(
    makeRequest("/api/admin/settings/appearance/skins?validateOnly=true", {
      method: "POST",
      json: makeTestSkinManifest({
        assets: { backgroundAssetId: "99999999-9999-4999-8999-999999999999" },
      }),
    }),
    deps,
  );
  assert.equal(validateMissingAsset.status, 404);
  assert.equal((await validateMissingAsset.json()).code, "BRANDING_ASSET_NOT_FOUND");

  // 3. validateOnly=true with valid manifest & uploaded raster -> 200 without DB mutation
  const manifest = makeTestSkinManifest({
    assets: { backgroundAssetId: uploadedRaster.assetId },
  });
  const validateOk = await handleInstallSkinPackage(
    makeRequest("/api/admin/settings/appearance/skins?validateOnly=true", {
      method: "POST",
      json: manifest,
    }),
    deps,
  );
  assert.equal(validateOk.status, 200);
  const validatedData = (await validateOk.json()).data;
  assert.equal(validatedData.valid, true);
  assert.equal(validatedData.skin.skinId, "sidebar-emerald");
  assert.ok(
    validatedData.skin.backgroundUrl.startsWith(
      `/api/admin/settings/appearance/assets/${uploadedRaster.assetId}?v=`,
    ),
  );
  assert.equal(invalidatedCount, 0);

  // Confirm DB still has 0 installed skins
  const adminCheck = await handleGetAdminAppearance(
    makeRequest("/api/admin/settings/appearance"),
    deps,
  );
  assert.equal((await adminCheck.json()).data.skins.length, 0);

  // 4. Install skin package -> 201 (starts disabled)
  const installRes = await handleInstallSkinPackage(
    makeRequest("/api/admin/settings/appearance/skins", {
      method: "POST",
      json: manifest,
    }),
    deps,
  );
  assert.equal(installRes.status, 201);
  const installed = (await installRes.json()).data;
  assert.equal(installed.skins.length, 1);
  assert.equal(installed.skins[0].enabled, false);
  assert.ok(
    installed.skins[0].backgroundUrl.startsWith(
      `/api/admin/settings/appearance/assets/${uploadedRaster.assetId}?v=`,
    ),
  );

  // Duplicate validateOnly & install -> 409 SKIN_PACKAGE_ID_CONFLICT
  const dupValidateRes = await handleInstallSkinPackage(
    makeRequest("/api/admin/settings/appearance/skins?validateOnly=true", {
      method: "POST",
      json: manifest,
    }),
    deps,
  );
  assert.equal(dupValidateRes.status, 409);
  assert.equal((await dupValidateRes.json()).code, "SKIN_PACKAGE_ID_CONFLICT");

  // Raster still 404 publicly while skin is disabled
  const publicBeforeEnable = await handleGetPublicBrandingAsset(
    makeRequest(`/api/branding/assets/${uploadedRaster.assetId}`),
    uploadedRaster.assetId,
    { repository, storage },
  );
  assert.equal(publicBeforeEnable.status, 404);

  // 5. Incompatible layout_id='topnav' with default='sidebar-emerald' -> 400 SKIN_LAYOUT_INCOMPATIBLE
  const incompatRes = await handleMutateAdminTheme(
    makeRequest("/api/admin/settings/appearance/theme", {
      method: "POST",
      json: {
        expected_version: 1,
        layout_id: "topnav",
        default_theme_id: "sidebar-emerald",
        enabled_theme_ids: ["sidebar-emerald", "hr-partner"],
        allow_user_theme_override: true,
      },
    }),
    deps,
  );
  assert.equal(incompatRes.status, 400);
  assert.equal((await incompatRes.json()).code, "SKIN_LAYOUT_INCOMPATIBLE");

  // 6. Compatible layout_id='sidebar' -> 200, enables skin & public raster URL
  const saveThemeRes = await handleMutateAdminTheme(
    makeRequest("/api/admin/settings/appearance/theme", {
      method: "POST",
      json: {
        expected_version: 1,
        layout_id: "sidebar",
        default_theme_id: "sidebar-emerald",
        enabled_theme_ids: ["sidebar-emerald", "hr-partner"],
        allow_user_theme_override: true,
      },
    }),
    deps,
  );
  assert.equal(saveThemeRes.status, 200);
  const saved = (await saveThemeRes.json()).data;
  assert.equal(saved.theme.layoutId, "sidebar");
  assert.equal(saved.theme.version, 2);
  assert.equal(saved.skins[0].enabled, true);

  const pubPayload = await repository.getPublicAppearance();
  assert.equal(pubPayload.ok, true);
  if (pubPayload.ok) {
    assert.equal(pubPayload.data.theme.layoutId, "sidebar");
    assert.equal(pubPayload.data.skins.length, 1);
    assert.ok(
      pubPayload.data.skins[0].backgroundUrl.startsWith(
        `/api/branding/assets/${uploadedRaster.assetId}?v=`,
      ),
    );
  }

  const publicAfterEnable = await handleGetPublicBrandingAsset(
    makeRequest(`/api/branding/assets/${uploadedRaster.assetId}`),
    uploadedRaster.assetId,
    { repository, storage },
  );
  assert.equal(publicAfterEnable.status, 200);

  // 7. Delete active default skin -> 409 SKIN_PACKAGE_IN_USE
  const deleteInUse = await handleDeleteSkinPackage(
    makeRequest("/api/admin/settings/appearance/skins/sidebar-emerald?expected_version=2", {
      method: "DELETE",
    }),
    "sidebar-emerald",
    deps,
  );
  assert.equal(deleteInUse.status, 409);
  assert.equal((await deleteInUse.json()).code, "SKIN_PACKAGE_IN_USE");

  // 8. Switch default back to hr-partner -> v3, then delete -> 200 v4
  await handleMutateAdminTheme(
    makeRequest("/api/admin/settings/appearance/theme", {
      method: "POST",
      json: {
        expected_version: 2,
        layout_id: "sidebar",
        default_theme_id: "hr-partner",
        enabled_theme_ids: ["hr-partner", "sidebar-emerald"],
        allow_user_theme_override: true,
      },
    }),
    deps,
  );

  const deleteOk = await handleDeleteSkinPackage(
    makeRequest("/api/admin/settings/appearance/skins/sidebar-emerald?expected_version=3", {
      method: "DELETE",
    }),
    "sidebar-emerald",
    deps,
  );
  assert.equal(deleteOk.status, 200);
  const afterDelete = (await deleteOk.json()).data;
  assert.equal(afterDelete.theme.version, 4);
  assert.deepEqual(afterDelete.skins, []);
});

test("white-label identity fields and allow_user_layout_override roundtrip, preserve, clear, and validate", async () => {
  assert.deepEqual(resolveBrandingIdentity(null), DEFAULT_ORG_BRANDING_IDENTITY);
  assert.deepEqual(
    resolveBrandingIdentity({
      brandName: " AcmeStaff ",
      shortName: "  ",
      companyLegalName: " Acme JSC ",
      supportHotline: "1900 8888",
    }),
    {
      brandName: "AcmeStaff",
      shortName: DEFAULT_BI_SHORT_NAME,
      companyLegalName: "Acme JSC",
      supportHotline: "1900 8888",
    },
  );
  assert.equal(resolveBrandingIdentity({}).supportHotline, DEFAULT_BI_SUPPORT_HOTLINE);
  assert.equal(resolveBrandingIdentity({ supportHotline: undefined }).supportHotline, DEFAULT_BI_SUPPORT_HOTLINE);
  assert.equal(resolveBrandingIdentity({ supportHotline: "" }).supportHotline, "");
  assert.equal(resolveBrandingIdentity({ supportHotline: "   " }).supportHotline, "");
  assert.equal(formatHotlineHref("0366 060 116"), "tel:0366060116");
  assert.equal(formatHotlineHref("+84 366-060.116"), "tel:+84366060116");
  assert.equal(formatHotlineHref("  "), "");
  assert.equal(formatHotlineHref("+++"), "");

  const db = await createAppearanceDb();
  const repository = createServiceAppearanceRepository(makePgliteRpc(db));
  const deps = {
    resolveSession: fullAdminSession(),
    repository,
    invalidateCache: () => {},
    revalidateLayout: () => {},
  };

  const applyCustom = await handleMutateAdminBranding(
    makeRequest("/api/admin/settings/appearance/branding", {
      method: "POST",
      json: {
        action: "apply",
        expected_version: 1,
        brand_name: "AcmeStaff",
        short_name: " ACME ",
        company_legal_name: "Acme Staffing JSC",
        support_hotline: "1900 8888",
        app_title: "Acme BI",
        logo_asset_id: null,
        favicon_asset_id: null,
      },
    }),
    deps,
  );
  assert.equal(applyCustom.status, 200);
  const custom = (await applyCustom.json()).data;
  assert.equal(custom.branding.shortName, "ACME");
  assert.equal(custom.branding.companyLegalName, "Acme Staffing JSC");
  assert.equal(custom.branding.supportHotline, "1900 8888");
  assert.equal(custom.revisions[0].shortName, "ACME");
  assert.equal(custom.revisions[0].companyLegalName, "Acme Staffing JSC");
  assert.equal(custom.revisions[0].supportHotline, "1900 8888");

  // Omitting optional identity fields preserves active revision values.
  const applyOmitted = await handleMutateAdminBranding(
    makeRequest("/api/admin/settings/appearance/branding", {
      method: "POST",
      json: {
        action: "apply",
        expected_version: 2,
        brand_name: "AcmeStaff v2",
        app_title: "Acme BI v2",
        logo_asset_id: null,
        favicon_asset_id: null,
      },
    }),
    deps,
  );
  assert.equal(applyOmitted.status, 200);
  const preserved = (await applyOmitted.json()).data;
  assert.equal(preserved.branding.shortName, "ACME");
  assert.equal(preserved.branding.companyLegalName, "Acme Staffing JSC");
  assert.equal(preserved.branding.supportHotline, "1900 8888");

  // Empty support_hotline clears it without reverting to default.
  const applyCleared = await handleMutateAdminBranding(
    makeRequest("/api/admin/settings/appearance/branding", {
      method: "POST",
      json: {
        action: "apply",
        expected_version: 3,
        brand_name: "AcmeStaff v3",
        app_title: "Acme BI v3",
        support_hotline: "   ",
        logo_asset_id: null,
        favicon_asset_id: null,
      },
    }),
    deps,
  );
  assert.equal(applyCleared.status, 200);
  assert.equal((await applyCleared.json()).data.branding.supportHotline, "");

  // Invalid identity payloads return 400.
  for (const patch of [
    { short_name: "" },
    { short_name: "x".repeat(25) },
    { short_name: "A\u0007B" },
    { short_name: null },
    { company_legal_name: "   " },
    { company_legal_name: "x".repeat(161) },
    { support_hotline: "1".repeat(33) },
    { support_hotline: "1900\u0000" },
  ]) {
    const bad = await handleMutateAdminBranding(
      makeRequest("/api/admin/settings/appearance/branding", {
        method: "POST",
        json: {
          action: "apply",
          expected_version: 4,
          brand_name: "AcmeStaff",
          app_title: "Acme BI",
          logo_asset_id: null,
          favicon_asset_id: null,
          ...patch,
        },
      }),
      deps,
    );
    assert.equal(bad.status, 400, `expected 400 for ${JSON.stringify(patch)}`);
  }

  // Restore rev 1 recovers default identity fields.
  const rev1Id = custom.revisions.find((r) => r.revisionNumber === 1).revisionId;
  const restored = await handleMutateAdminBranding(
    makeRequest("/api/admin/settings/appearance/branding", {
      method: "POST",
      json: { action: "restore", expected_version: 4, target_revision_id: rev1Id },
    }),
    deps,
  );
  assert.equal(restored.status, 200);
  const restoredBody = (await restored.json()).data;
  assert.equal(restoredBody.branding.shortName, DEFAULT_BI_SHORT_NAME);
  assert.equal(restoredBody.branding.companyLegalName, DEFAULT_BI_COMPANY_LEGAL_NAME);
  assert.equal(restoredBody.branding.supportHotline, DEFAULT_BI_SUPPORT_HOTLINE);

  // allow_user_layout_override saves, preserves when omitted, and rejects non-booleans.
  const badTheme = await handleMutateAdminTheme(
    makeRequest("/api/admin/settings/appearance/theme", {
      method: "POST",
      json: {
        expected_version: 1,
        default_theme_id: "hr-partner",
        enabled_theme_ids: ["hr-partner"],
        allow_user_theme_override: true,
        allow_user_layout_override: "false",
      },
    }),
    deps,
  );
  assert.equal(badTheme.status, 400);

  const lockLayout = await handleMutateAdminTheme(
    makeRequest("/api/admin/settings/appearance/theme", {
      method: "POST",
      json: {
        expected_version: 1,
        default_theme_id: "hr-partner",
        enabled_theme_ids: ["hr-partner"],
        allow_user_theme_override: true,
        allow_user_layout_override: false,
      },
    }),
    deps,
  );
  assert.equal(lockLayout.status, 200);
  assert.equal((await lockLayout.json()).data.theme.allowUserLayoutOverride, false);

  const keepLayoutLock = await handleMutateAdminTheme(
    makeRequest("/api/admin/settings/appearance/theme", {
      method: "POST",
      json: {
        expected_version: 2,
        default_theme_id: "hr-partner",
        enabled_theme_ids: ["hr-partner"],
        allow_user_theme_override: false,
      },
    }),
    deps,
  );
  assert.equal(keepLayoutLock.status, 200);
  assert.equal((await keepLayoutLock.json()).data.theme.allowUserLayoutOverride, false);
});

test("GET & PUT /api/appearance/preferences enforce CSRF, authority headers, internal BI actor isolation, and synced Set-Cookie headers", async () => {
  const db = await createAppearanceDb();
  const repository = createServiceAppearanceRepository(makePgliteRpc(db));

  const internalSession = (authId, appId) => async () => ({
    actor: {
      ok: true,
      actor: {
        auth_subject: authId,
        app_user_id: appId,
        display_name: "Staff",
        enabled: true,
        capabilities: [],
        scopes: [],
        self_recruiter_suggestion: null,
        session: { provider: "supabase", verification: "getUser", authenticated_at: null },
      },
    },
    response_headers: {},
  });

  // 1. CSRF & disallowed authority headers rejected
  const csrfDenied = await handlePutUserAppearancePreferences(
    new Request(`${ORIGIN}/api/appearance/preferences`, {
      method: "PUT",
      headers: {
        Origin: FOREIGN_ORIGIN,
        Host: "bi.hrpartner.vn",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        layout_preference: "sidebar",
        color_mode_preference: "dark",
        theme_id: "emerald-growth",
        hidden_theme_ids: [],
      }),
    }),
    { resolveSession: internalSession(HR_AUTH_ID, HR_APP_ID), repository },
  );
  assert.equal(csrfDenied.status, 403);

  const headerDenied = await handleGetUserAppearancePreferences(
    new Request(`${ORIGIN}/api/appearance/preferences`, {
      headers: { "x-app-user-id": HR_APP_ID },
    }),
    { resolveSession: internalSession(HR_AUTH_ID, HR_APP_ID), repository },
  );
  assert.equal(headerDenied.status, 400);

  // 2. Partner & Worker actors rejected with 403 FORBIDDEN; unauthenticated rejected with 401
  const unauthRes = await handleGetUserAppearancePreferences(
    new Request(`${ORIGIN}/api/appearance/preferences`),
    {
      resolveSession: async () => ({
        actor: { ok: false, reason: "UNAUTHENTICATED" },
        response_headers: {},
      }),
      repository,
    },
  );
  assert.equal(unauthRes.status, 401);

  const partnerRes = await handlePutUserAppearancePreferences(
    new Request(`${ORIGIN}/api/appearance/preferences`, {
      method: "PUT",
      headers: {
        Origin: ORIGIN,
        Host: "bi.hrpartner.vn",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        layout_preference: "sidebar",
        color_mode_preference: "dark",
        theme_id: "emerald-growth",
        hidden_theme_ids: [],
      }),
    }),
    {
      resolveSession: async () => ({
        actor: {
          ok: true,
          actor: {
            auth_subject: HR_AUTH_ID,
            app_user_id: HR_APP_ID,
            display_name: "Vendor",
            enabled: true,
            capabilities: [],
            scopes: [],
            self_recruiter_suggestion: null,
            partner_account: {
              partner_account_id: ADMIN_AUTH_ID,
              partner_kind: "VENDOR",
              vendor_id: "V1",
              collaborator_id: null,
              partner_id: "V1",
              partner_display_name: "Vendor",
              partner_active: true,
              canonical_code: "v1",
              username: "v1",
              account_state: "ACTIVE",
              activated_at: "2026-12-01T00:00:00Z",
              must_change_password: false,
              password_changed_at: "2026-12-01T00:00:00Z",
            },
            session: { provider: "supabase", verification: "getUser", authenticated_at: null },
          },
        },
        response_headers: {},
      }),
      repository,
    },
  );
  assert.equal(partnerRes.status, 403);

  // 3. HR Operator (non-admin internal BI staff) saves personal preferences -> persists in DB + emits synced Set-Cookie headers
  const saveHr = await handlePutUserAppearancePreferences(
    new Request(`${ORIGIN}/api/appearance/preferences`, {
      method: "PUT",
      headers: {
        Origin: ORIGIN,
        Host: "bi.hrpartner.vn",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        layout_preference: "sidebar",
        color_mode_preference: "dark",
        theme_id: "emerald-growth",
        hidden_theme_ids: ["violet-future", "emerald-growth"],
      }),
    }),
    { resolveSession: internalSession(HR_AUTH_ID, HR_APP_ID), repository },
  );
  assert.equal(saveHr.status, 200);
  const savedPayload = await saveHr.json();
  assert.equal(savedPayload.ok, true);
  assert.match(savedPayload.data.account_scope_key, /^[0-9a-f]{16}$/);
  assert.equal(savedPayload.data.account_scope_key.includes(HR_APP_ID.slice(0, 8)), false);
  assert.equal(savedPayload.data.layout_preference, "sidebar");
  assert.equal(savedPayload.data.color_mode_preference, "dark");
  assert.equal(savedPayload.data.theme_id, "emerald-growth");
  assert.deepEqual(savedPayload.data.hidden_theme_ids, ["violet-future"]);

  const setCookies = saveHr.headers.getSetCookie();
  assert.ok(setCookies.some((c) => c.startsWith(`bi_pref_scope=${savedPayload.data.account_scope_key};`)));
  assert.ok(setCookies.some((c) => c.startsWith("bi_pref_layout=sidebar;")));
  assert.ok(setCookies.some((c) => c.startsWith("bi_pref_color_mode=dark;")));
  assert.ok(setCookies.some((c) => c.startsWith("bi_pref_theme=emerald-growth;")));

  // 4. Admin account reading GET /api/appearance/preferences gets isolated default state and distinct account_scope_key
  const getAdmin = await handleGetUserAppearancePreferences(
    new Request(`${ORIGIN}/api/appearance/preferences`),
    { resolveSession: internalSession(ADMIN_AUTH_ID, ADMIN_APP_ID), repository },
  );
  assert.equal(getAdmin.status, 200);
  const adminPayload = await getAdmin.json();
  assert.notEqual(adminPayload.data.account_scope_key, savedPayload.data.account_scope_key);
  assert.equal(adminPayload.data.layout_preference, "system");
  assert.equal(adminPayload.data.color_mode_preference, "system");
  assert.equal(adminPayload.data.theme_id, null);
  assert.deepEqual(adminPayload.data.hidden_theme_ids, []);
});
