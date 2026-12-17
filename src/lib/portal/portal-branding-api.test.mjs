import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import sharp from "sharp";

import {
  handleGetPublicBrandingAsset,
  handleUploadBrandingAsset,
} from "../appearance/appearance-api.ts";
import {
  buildBrandingObjectKey,
  createBrandingStorage,
  sanitizeBrandingAsset,
} from "../appearance/branding-storage.ts";
import { createServiceAppearanceRepository } from "../appearance/repository.ts";
import {
  handleGetAdminPortalBranding,
  handleMutateAdminPortalBranding,
} from "./portal-branding-api.ts";
import {
  DEFAULT_PORTAL_APP_TITLE,
  DEFAULT_PORTAL_BRANDING,
  DEFAULT_PORTAL_BRAND_NAME,
  DEFAULT_PORTAL_LOGIN_TITLE,
  DEFAULT_PORTAL_LOGO_SRC,
  DEFAULT_PORTAL_SLOGAN,
  DEFAULT_PORTAL_SUPPORT_HOTLINE,
  PORTAL_APP_TITLE_MAX_LENGTH,
  PORTAL_BRAND_NAME_MAX_LENGTH,
  PORTAL_SLOGAN_MAX_LENGTH,
  PORTAL_SUPPORT_HOTLINE_MAX_LENGTH,
  buildPortalLoginTitle,
  resolvePortalLoginDocumentTitle,
  validatePortalBrandingMutationBody,
} from "./portal-branding-contract.ts";
import { createServicePortalBrandingRepository } from "./portal-branding-repository.ts";
import {
  getPublicPortalBranding,
  invalidatePortalBrandingCache,
} from "./server-portal-branding.ts";

const ORIGIN = "https://bi.hrpartner.vn";
const FOREIGN_ORIGIN = "https://evil.example";
const ADMIN_AUTH_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_APP_ID = "22222222-2222-4222-8222-222222222222";
const HR_AUTH_ID = "33333333-3333-4333-8333-333333333333";
const HR_APP_ID = "44444444-4444-4444-8444-444444444444";

async function createPortalBrandingDb() {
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

  await db.query(
    `insert into auth.users (id, email) values ($1::uuid, 'admin@hrpartner.local'), ($2::uuid, 'hr@hrpartner.local')`,
    [ADMIN_AUTH_ID, HR_AUTH_ID],
  );
  await db.query(
    `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed)
     values ($1::uuid, $2::uuid, 'System Owner', true, true),
            ($3::uuid, $4::uuid, 'HR Operator', true, true)`,
    [ADMIN_APP_ID, ADMIN_AUTH_ID, HR_APP_ID, HR_AUTH_ID],
  );
  await db.query(
    `insert into public.authz_user_group_members (group_id, app_user_id, reason)
     select g.group_id, $1::uuid, 'portal branding api admin' from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'
     union all
     select g.group_id, $2::uuid, 'portal branding api hr' from public.authz_user_groups g where g.code = 'HR_CATALOG_OPERATOR'`,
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
        case "org_branding_get_asset_v1":
          query = "select public.org_branding_get_asset_v1($1::uuid) as res";
          params = [args.p_asset_id];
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
        case "org_appearance_get_public_v1":
          query = "select public.org_appearance_get_public_v1() as res";
          break;
        case "portal_branding_get_public_v1":
          query = "select public.portal_branding_get_public_v1() as res";
          break;
        case "portal_branding_admin_get_v1":
          query = "select public.portal_branding_admin_get_v1($1::uuid) as res";
          params = [args.p_actor_user_id];
          break;
        case "portal_branding_save_revision_v2":
          query =
            "select public.portal_branding_save_revision_v2($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::uuid, $7::text) as res";
          params = [
            args.p_actor_user_id,
            args.p_expected_version,
            args.p_brand_name,
            args.p_app_title,
            args.p_slogan,
            args.p_logo_asset_id,
            args.p_support_hotline,
          ];
          break;
        case "portal_branding_save_revision_v1":
          query =
            "select public.portal_branding_save_revision_v1($1::uuid, $2::integer, $3::text, $4::text, $5::text, $6::uuid) as res";
          params = [
            args.p_actor_user_id,
            args.p_expected_version,
            args.p_brand_name,
            args.p_app_title,
            args.p_slogan,
            args.p_logo_asset_id,
          ];
          break;
        case "branding_revisions_before_v1":
          query = "select public.branding_revisions_before_v1($1::uuid, $2::text, $3::integer) as res";
          params = [args.p_actor_user_id, args.p_scope, args.p_before_revision_number];
          break;
        case "portal_branding_delete_revision_v1":
          query = "select public.portal_branding_delete_revision_v1($1::uuid, $2::integer, $3::uuid) as res";
          params = [args.p_actor_user_id, args.p_expected_version, args.p_target_revision_id];
          break;
        case "portal_branding_restore_revision_v1":
          query =
            "select public.portal_branding_restore_revision_v1($1::uuid, $2::integer, $3::uuid) as res";
          params = [
            args.p_actor_user_id,
            args.p_expected_version,
            args.p_target_revision_id,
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

test("portal-branding-contract validates defaults, titles, control chars, lengths, and authority keys", () => {
  assert.equal(DEFAULT_PORTAL_BRAND_NAME, "Việc làm HRPartner");
  assert.equal(DEFAULT_PORTAL_APP_TITLE, "Việc làm HRPartner");
  assert.equal(DEFAULT_PORTAL_LOGIN_TITLE, "Đăng nhập — HRPartner");
  assert.equal(DEFAULT_PORTAL_SLOGAN, "Bản đồ 3D Khu công nghiệp & Nhà máy");
  assert.equal(DEFAULT_PORTAL_LOGO_SRC, "/brand/hrpartner-logo.png");
  assert.equal(DEFAULT_PORTAL_SUPPORT_HOTLINE, "0366 060 116");
  assert.equal(buildPortalLoginTitle(), DEFAULT_PORTAL_LOGIN_TITLE);
  assert.equal(buildPortalLoginTitle("  "), DEFAULT_PORTAL_LOGIN_TITLE);
  assert.equal(buildPortalLoginTitle(" AcmeStaff "), "Đăng nhập — AcmeStaff");

  assert.equal(resolvePortalLoginDocumentTitle(DEFAULT_PORTAL_BRANDING), DEFAULT_PORTAL_LOGIN_TITLE);
  assert.equal(
    resolvePortalLoginDocumentTitle({
      ...DEFAULT_PORTAL_BRANDING,
      appTitle: "Tuyển dụng ABC",
      isDefault: false,
    }),
    "Đăng nhập — Tuyển dụng ABC",
  );

  // Control characters rejected
  assert.throws(
    () =>
      validatePortalBrandingMutationBody({
        action: "apply",
        expected_version: 1,
        brand_name: "Test\u0007",
        app_title: "Title",
        slogan: "Slogan",
        logo_asset_id: null,
      }),
    (err) => err.code === "PORTAL_BRANDING_VALIDATION_ERROR",
  );

  // Max lengths enforced
  assert.throws(() =>
    validatePortalBrandingMutationBody({
      action: "apply",
      expected_version: 1,
      brand_name: "a".repeat(PORTAL_BRAND_NAME_MAX_LENGTH + 1),
      app_title: "Title",
      slogan: "Slogan",
      logo_asset_id: null,
    }),
  );
  assert.throws(() =>
    validatePortalBrandingMutationBody({
      action: "apply",
      expected_version: 1,
      brand_name: "Brand",
      app_title: "a".repeat(PORTAL_APP_TITLE_MAX_LENGTH + 1),
      slogan: "Slogan",
      logo_asset_id: null,
    }),
  );
  assert.throws(() =>
    validatePortalBrandingMutationBody({
      action: "apply",
      expected_version: 1,
      brand_name: "Brand",
      app_title: "Title",
      slogan: "a".repeat(PORTAL_SLOGAN_MAX_LENGTH + 1),
      logo_asset_id: null,
    }),
  );
  assert.throws(() =>
    validatePortalBrandingMutationBody({
      action: "apply",
      expected_version: 1,
      brand_name: "Brand",
      app_title: "Title",
      slogan: "Slogan",
      support_hotline: "1".repeat(PORTAL_SUPPORT_HOTLINE_MAX_LENGTH + 1),
      logo_asset_id: null,
    }),
  );
  assert.throws(() =>
    validatePortalBrandingMutationBody({
      action: "apply",
      expected_version: 1,
      brand_name: "Brand",
      app_title: "Title",
      slogan: "Slogan",
      support_hotline: "1900\u0007",
      logo_asset_id: null,
    }),
  );

  // Forbidden authority keys rejected
  assert.throws(
    () =>
      validatePortalBrandingMutationBody({
        action: "apply",
        expected_version: 1,
        brand_name: "Brand",
        app_title: "Title",
        slogan: "Slogan",
        logo_asset_id: null,
        actor_id: ADMIN_APP_ID,
      }),
    (err) => err.code === "CLIENT_AUTHORITY_FIELD_FORBIDDEN",
  );
});

test("portal_logo sanitization, object key prefix, and admin portal-branding API roundtrip", async () => {
  const db = await createPortalBrandingDb();
  const rpc = makePgliteRpc(db);
  const appearanceRepo = createServiceAppearanceRepository(rpc);
  const portalRepo = createServicePortalBrandingRepository(rpc);
  const { store, storage } = makeInMemoryStorage();

  // Object key format check
  const sampleId = "55555555-5555-4555-8555-555555555555";
  assert.equal(
    buildBrandingObjectKey("production", "portal_logo", sampleId, "image/webp"),
    `branding/production/portal-logos/${sampleId}.webp`,
  );

  const webpBuffer = await sharp({
    create: {
      width: 240,
      height: 60,
      channels: 4,
      background: { r: 15, g: 118, b: 110, alpha: 1 },
    },
  })
    .webp()
    .toBuffer();

  const sanitized = await sanitizeBrandingAsset({
    kind: "portal_logo",
    bytes: webpBuffer,
    fileName: "portal-logo.webp",
    declaredMimeType: "image/webp",
  });
  assert.equal(sanitized.kind, "portal_logo");
  assert.equal(sanitized.mimeType, "image/webp");
  assert.equal(sanitized.width, 240);
  assert.equal(sanitized.height, 60);

  let invalidatedCount = 0;
  let revalidatedCount = 0;
  const portalDeps = {
    resolveSession: fullAdminSession(),
    repository: portalRepo,
    invalidateCache: () => {
      invalidatedCount += 1;
    },
    revalidatePaths: () => {
      revalidatedCount += 1;
    },
  };

  // Auth / RBAC / Header / CSRF guards
  const res401 = await handleGetAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding"),
    { resolveSession: unauthenticatedSession(), repository: portalRepo },
  );
  assert.equal(res401.status, 401);

  const res403 = await handleGetAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding"),
    { resolveSession: nonFullAdminHrSession(), repository: portalRepo },
  );
  assert.equal(res403.status, 403);

  const resHeader = await handleGetAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding", {
      headers: { "x-app-user-id": ADMIN_APP_ID },
    }),
    portalDeps,
  );
  assert.equal(resHeader.status, 400);

  const resCsrf = await handleMutateAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding", {
      method: "POST",
      origin: FOREIGN_ORIGIN,
      json: {
        action: "apply",
        expected_version: 1,
        brand_name: "Evil",
        app_title: "Evil",
        slogan: "Evil",
        logo_asset_id: null,
      },
    }),
    portalDeps,
  );
  assert.equal(resCsrf.status, 403);

  // Initial GET
  const getRes = await handleGetAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding"),
    portalDeps,
  );
  assert.equal(getRes.status, 200);
  assert.equal(getRes.headers.get("cache-control"), "private, no-store");
  const initialBody = (await getRes.json()).data;
  assert.equal(initialBody.active.brandName, DEFAULT_PORTAL_BRAND_NAME);
  assert.equal(initialBody.active.isDefault, true);
  assert.equal(initialBody.revisions.length, 1);

  // Upload portal_logo via /api/admin/settings/appearance/assets
  const form = new FormData();
  form.set("kind", "portal_logo");
  form.set("file", new File([webpBuffer], "portal.webp", { type: "image/webp" }));
  const uploadRes = await handleUploadBrandingAsset(
    makeRequest("/api/admin/settings/appearance/assets", {
      method: "POST",
      body: form,
    }),
    {
      resolveSession: fullAdminSession(),
      repository: appearanceRepo,
      storage,
    },
  );
  assert.equal(uploadRes.status, 201);
  const uploaded = (await uploadRes.json()).data;
  assert.equal(uploaded.kind, "portal_logo");
  assert.ok(uploaded.url.startsWith(`/api/admin/settings/appearance/assets/${uploaded.assetId}?v=`));
  assert.ok(
    [...store.keys()].some((key) => key === `preview/portal-logos/${uploaded.assetId}.webp` || key === `branding/preview/portal-logos/${uploaded.assetId}.webp`),
  );
  assert.ok(store.has(`branding/preview/portal-logos/${uploaded.assetId}.webp`));

  // Draft asset returns 404 publicly before apply
  const draftPublicRes = await handleGetPublicBrandingAsset(
    makeRequest(`/api/branding/assets/${uploaded.assetId}`),
    uploaded.assetId,
    { repository: appearanceRepo, storage },
  );
  assert.equal(draftPublicRes.status, 404);

  // Apply portal branding -> 200, invalidates cache & revalidates paths
  const applyRes = await handleMutateAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding", {
      method: "POST",
      json: {
        action: "apply",
        expected_version: 1,
        brand_name: "Việc làm Hải Phòng",
        app_title: "Cổng việc làm Hải Phòng",
        slogan: "Việc làm KCN Hải Phòng",
        logo_asset_id: uploaded.assetId,
      },
    }),
    portalDeps,
  );
  assert.equal(applyRes.status, 200);
  const applied = (await applyRes.json()).data;
  assert.equal(applied.active.brandName, "Việc làm Hải Phòng");
  assert.equal(applied.active.appTitle, "Cổng việc làm Hải Phòng");
  assert.equal(applied.active.slogan, "Việc làm KCN Hải Phòng");
  assert.equal(applied.active.logoAssetId, uploaded.assetId);
  assert.ok(applied.active.logoUrl.startsWith(`/api/branding/assets/${uploaded.assetId}?v=`));
  assert.equal(applied.active.isDefault, false);
  assert.equal(applied.active.version, 2);
  assert.equal(invalidatedCount, 1);
  assert.equal(revalidatedCount, 1);

  // Now public asset endpoint returns 200
  const pubAssetRes = await handleGetPublicBrandingAsset(
    makeRequest(`/api/branding/assets/${uploaded.assetId}`),
    uploaded.assetId,
    { repository: appearanceRepo, storage },
  );
  assert.equal(pubAssetRes.status, 200);

  // Stale expected_version -> 409 with current_version and message
  const conflictRes = await handleMutateAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding", {
      method: "POST",
      json: {
        action: "apply",
        expected_version: 1,
        brand_name: "Race",
        app_title: "Race",
        slogan: "Race",
        logo_asset_id: null,
      },
    }),
    portalDeps,
  );
  assert.equal(conflictRes.status, 409);
  const conflictBody = await conflictRes.json();
  assert.equal(conflictBody.ok, false);
  assert.equal(conflictBody.code, "PORTAL_BRANDING_VERSION_CONFLICT");
  assert.equal(conflictBody.current_version, 2);
  assert.equal(typeof conflictBody.message, "string");
  assert.ok(conflictBody.message.includes("2"));

  // Restore default revision
  const restoreRes = await handleMutateAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding", {
      method: "POST",
      json: {
        action: "restore",
        expected_version: 2,
        target_revision_id: applied.defaultRevisionId,
      },
    }),
    portalDeps,
  );
  assert.equal(restoreRes.status, 200);
  const restored = (await restoreRes.json()).data;
  assert.equal(restored.active.isDefault, true);
  assert.equal(restored.active.logoUrl, DEFAULT_PORTAL_LOGO_SRC);
  assert.equal(restored.active.version, 3);
  assert.equal(invalidatedCount, 2);
  assert.equal(revalidatedCount, 2);

  const olderRes = await handleGetAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding?before_revision_number=3"),
    portalDeps,
  );
  assert.equal(olderRes.status, 200);
  const older = (await olderRes.json()).data;
  assert.equal(older.active.revisionId, restored.active.revisionId);
  assert.deepEqual(older.revisions.map((revision) => revision.revisionNumber), [2, 1]);
  const invalidHistoryRes = await handleGetAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding?before_revision_number=2.5"),
    portalDeps,
  );
  assert.equal(invalidHistoryRes.status, 400);

  const deleteRevision = (targetRevisionId, expectedVersion, dependencies = portalDeps) =>
    handleMutateAdminPortalBranding(
      makeRequest("/api/admin/settings/portal-branding", {
        method: "POST",
        json: {
          action: "delete",
          expected_version: expectedVersion,
          target_revision_id: targetRevisionId,
        },
      }),
      dependencies,
    );

  const activeDelete = await deleteRevision(restored.active.revisionId, 3);
  assert.equal(activeDelete.status, 409);
  assert.equal((await activeDelete.json()).code, "PORTAL_BRANDING_REVISION_ACTIVE");
  const staleDelete = await deleteRevision(applied.defaultRevisionId, 2);
  assert.equal(staleDelete.status, 409);
  assert.equal((await staleDelete.json()).code, "PORTAL_BRANDING_VERSION_CONFLICT");
  const deniedDelete = await deleteRevision(applied.defaultRevisionId, 3, {
    ...portalDeps,
    resolveSession: nonFullAdminHrSession(),
  });
  assert.equal(deniedDelete.status, 403);

  const deletedRes = await deleteRevision(applied.defaultRevisionId, 3);
  assert.equal(deletedRes.status, 200);
  const { data: afterDelete } = await deletedRes.json();
  assert.equal(afterDelete.active.revisionId, restored.active.revisionId);
  assert.equal(afterDelete.active.version, 4);
  assert.deepEqual(afterDelete.revisions.map((revision) => revision.revisionNumber), [3, 2]);
  assert.equal(afterDelete.revisions[0].sourceRevisionId, null);
  assert.equal((await deleteRevision(applied.defaultRevisionId, 4)).status, 404);
  assert.equal(afterDelete.defaultRevisionId, null);

  // Recreate the built-in defaults after the original default snapshot was removed.
  const restoredCustom = await handleMutateAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding", {
      method: "POST",
      json: { action: "restore", expected_version: 4, target_revision_id: applied.active.revisionId },
    }),
    portalDeps,
  );
  assert.equal(restoredCustom.status, 200);
  assert.equal((await restoredCustom.json()).data.active.logoAssetId, uploaded.assetId);

  const rebuiltDefaults = await handleMutateAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding", {
      method: "POST",
      json: {
        action: "apply",
        expected_version: 5,
        brand_name: DEFAULT_PORTAL_BRAND_NAME,
        app_title: DEFAULT_PORTAL_APP_TITLE,
        slogan: DEFAULT_PORTAL_SLOGAN,
        logo_asset_id: null,
      },
    }),
    portalDeps,
  );
  assert.equal(rebuiltDefaults.status, 200);
  const { data: newDefaults } = await rebuiltDefaults.json();
  assert.equal(newDefaults.active.isDefault, true);
  assert.equal(newDefaults.active.revisionNumber, 5);
  assert.equal(newDefaults.defaultRevisionId, null);

  // support_hotline roundtrip: set, preserve when omitted, clear to "", paginate, restore.
  const setHotline = await handleMutateAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding", {
      method: "POST",
      json: {
        action: "apply",
        expected_version: 6,
        brand_name: "Acme Jobs",
        app_title: "Acme Jobs",
        slogan: "Việc làm Acme",
        support_hotline: " 1900 9999 ",
        logo_asset_id: null,
      },
    }),
    portalDeps,
  );
  assert.equal(setHotline.status, 200);
  const hotlineRev = (await setHotline.json()).data;
  assert.equal(hotlineRev.active.supportHotline, "1900 9999");

  const omitHotline = await handleMutateAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding", {
      method: "POST",
      json: {
        action: "apply",
        expected_version: 7,
        brand_name: "Acme Jobs v2",
        app_title: "Acme Jobs v2",
        slogan: "Việc làm Acme",
        logo_asset_id: null,
      },
    }),
    portalDeps,
  );
  assert.equal(omitHotline.status, 200);
  assert.equal((await omitHotline.json()).data.active.supportHotline, "1900 9999");

  const clearHotline = await handleMutateAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding", {
      method: "POST",
      json: {
        action: "apply",
        expected_version: 8,
        brand_name: "Acme Jobs v3",
        app_title: "Acme Jobs v3",
        slogan: "Việc làm Acme",
        support_hotline: "",
        logo_asset_id: null,
      },
    }),
    portalDeps,
  );
  assert.equal(clearHotline.status, 200);
  assert.equal((await clearHotline.json()).data.active.supportHotline, "");

  const pagedHotline = await handleGetAdminPortalBranding(
    makeRequest("/api/admin/settings/portal-branding?before_revision_number=8"),
    portalDeps,
  );
  assert.equal(pagedHotline.status, 200);
  const pagedData = (await pagedHotline.json()).data;
  assert.equal(
    pagedData.revisions.find((r) => r.revisionId === hotlineRev.active.revisionId).supportHotline,
    "1900 9999",
  );
});

test("server-portal-branding caches for 5s, invalidates immediately, and fails safe to default", async () => {
  invalidatePortalBrandingCache();

  const fallback = await getPublicPortalBranding({
    loadFromRepository: async () => {
      throw new Error("DB unavailable");
    },
  });
  assert.deepEqual(fallback, DEFAULT_PORTAL_BRANDING);

  let fakeNow = 20_000;
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return {
      ...DEFAULT_PORTAL_BRANDING,
      brandName: `Portal-${calls}`,
      isDefault: false,
    };
  };

  const first = await getPublicPortalBranding({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(first.brandName, "Portal-1");
  assert.equal(calls, 1);

  fakeNow += 4_999;
  const cached = await getPublicPortalBranding({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(cached.brandName, "Portal-1");
  assert.equal(calls, 1);

  fakeNow += 1;
  const expired = await getPublicPortalBranding({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(expired.brandName, "Portal-2");
  assert.equal(calls, 2);

  invalidatePortalBrandingCache();
  assert.equal(
    globalThis[Symbol.for("mini-bi.portal-branding-cache.v1")]?.cachedEntry,
    null,
  );
  const invalidated = await getPublicPortalBranding({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(invalidated.brandName, "Portal-3");
  assert.equal(calls, 3);

  invalidatePortalBrandingCache();
});
