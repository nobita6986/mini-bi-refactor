import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

import {
  DEFAULT_MAINTENANCE_MESSAGE,
  DEFAULT_ORG_MAINTENANCE_STATE,
  MAINTENANCE_MESSAGE_MAX_LENGTH,
} from "./contract.ts";
import {
  handleGetAdminMaintenance,
  handleUpdateAdminMaintenance,
} from "./maintenance-api.ts";
import {
  classifyMaintenanceRpcError,
  createServiceMaintenanceRepository,
} from "./repository.ts";
import {
  getServerMaintenanceState,
  invalidateMaintenanceModeCache,
} from "./server-maintenance.ts";

const ORIGIN = "https://bi.hrpartner.vn";
const FOREIGN_ORIGIN = "https://evil.example";
const ADMIN_AUTH_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_APP_ID = "22222222-2222-4222-8222-222222222222";
const HR_AUTH_ID = "33333333-3333-4333-8333-333333333333";
const HR_APP_ID = "44444444-4444-4444-8444-444444444444";

async function createMaintenanceDb() {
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
        case "org_maintenance_get_public_v1":
          query = "select public.org_maintenance_get_public_v1() as res";
          break;
        case "org_maintenance_admin_get_v1":
          query = "select public.org_maintenance_admin_get_v1($1::uuid) as res";
          params = [args.p_actor_user_id];
          break;
        case "org_maintenance_update_v1":
          query =
            "select public.org_maintenance_update_v1($1::uuid, $2::integer, $3::boolean, $4::text, $5::boolean, $6::text) as res";
          params = [
            args.p_actor_user_id,
            args.p_expected_version,
            args.p_bi_enabled,
            args.p_bi_message,
            args.p_portal_enabled,
            args.p_portal_message,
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

test("maintenance admin API enforces Full Admin auth, CSRF, header hygiene, validation, and 409 conflict", async () => {
  const db = await createMaintenanceDb();
  const repository = createServiceMaintenanceRepository(makePgliteRpc(db));

  // 1. Unauthenticated -> 401
  const res401 = await handleGetAdminMaintenance(
    makeRequest("/api/admin/settings/maintenance"),
    {
      resolveSession: async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" } }),
      repository,
    },
  );
  assert.equal(res401.status, 401);
  assert.equal(res401.headers.get("cache-control"), "private, no-store");

  // 2. Non-Full-Admin -> 403 FORBIDDEN
  const res403 = await handleGetAdminMaintenance(
    makeRequest("/api/admin/settings/maintenance"),
    { resolveSession: nonFullAdminHrSession(), repository },
  );
  assert.equal(res403.status, 403);
  assert.equal((await res403.json()).code, "FORBIDDEN");

  // 3. Disallowed authority header -> 400
  const resHeader = await handleGetAdminMaintenance(
    makeRequest("/api/admin/settings/maintenance", {
      headers: { "x-app-user-id": ADMIN_APP_ID },
    }),
    { resolveSession: fullAdminSession(), repository },
  );
  assert.equal(resHeader.status, 400);
  assert.equal((await resHeader.json()).code, "CLIENT_AUTHORITY_FIELD_FORBIDDEN");

  // 4. Foreign origin on POST -> 403 CSRF_REJECTED
  const resCsrf = await handleUpdateAdminMaintenance(
    makeRequest("/api/admin/settings/maintenance", {
      method: "POST",
      origin: FOREIGN_ORIGIN,
      json: {
        expected_version: 1,
        bi_enabled: true,
        bi_message: DEFAULT_MAINTENANCE_MESSAGE,
        portal_enabled: false,
        portal_message: DEFAULT_MAINTENANCE_MESSAGE,
      },
    }),
    { resolveSession: fullAdminSession(), repository },
  );
  assert.equal(resCsrf.status, 403);
  assert.equal((await resCsrf.json()).code, "CSRF_REJECTED");

  // 5. GET defaults -> 200
  const getOk = await handleGetAdminMaintenance(
    makeRequest("/api/admin/settings/maintenance"),
    { resolveSession: fullAdminSession(), repository },
  );
  assert.equal(getOk.status, 200);
  assert.equal(getOk.headers.get("cache-control"), "private, no-store");
  const initData = (await getOk.json()).data;
  assert.equal(initData.biEnabled, false);
  assert.equal(initData.portalEnabled, false);
  assert.equal(initData.biMessage, DEFAULT_MAINTENANCE_MESSAGE);
  assert.equal(initData.portalMessage, DEFAULT_MAINTENANCE_MESSAGE);
  assert.equal(initData.version, 1);

  // 6. Validation errors -> 400
  const tooLong = await handleUpdateAdminMaintenance(
    makeRequest("/api/admin/settings/maintenance", {
      method: "POST",
      json: {
        expected_version: 1,
        bi_enabled: true,
        bi_message: "x".repeat(MAINTENANCE_MESSAGE_MAX_LENGTH + 1),
        portal_enabled: false,
        portal_message: DEFAULT_MAINTENANCE_MESSAGE,
      },
    }),
    { resolveSession: fullAdminSession(), repository },
  );
  assert.equal(tooLong.status, 400);
  assert.equal((await tooLong.json()).code, "ORG_MAINTENANCE_VALIDATION_ERROR");

  // 7. POST update -> 200, invalidates cache & revalidates layout
  let invalidated = 0;
  let revalidated = 0;
  const deps = {
    resolveSession: fullAdminSession(),
    repository,
    invalidateCache: () => {
      invalidated += 1;
    },
    revalidateLayout: () => {
      revalidated += 1;
    },
  };
  const postOk = await handleUpdateAdminMaintenance(
    makeRequest("/api/admin/settings/maintenance", {
      method: "POST",
      json: {
        expected_version: 1,
        bi_enabled: true,
        bi_message: "Đang bảo trì Web BI từ 22:00 - 22:30.",
        portal_enabled: false,
        portal_message: DEFAULT_MAINTENANCE_MESSAGE,
      },
    }),
    deps,
  );
  assert.equal(postOk.status, 200);
  const updated = (await postOk.json()).data;
  assert.equal(updated.biEnabled, true);
  assert.equal(updated.biMessage, "Đang bảo trì Web BI từ 22:00 - 22:30.");
  assert.equal(updated.portalEnabled, false);
  assert.equal(updated.version, 2);
  assert.equal(updated.updatedBy, ADMIN_APP_ID);
  assert.equal(updated.updatedByName, "System Owner");
  assert.equal(invalidated, 1);
  assert.equal(revalidated, 1);

  // 8. Stale version -> 409 with current_version & message
  const conflictRes = await handleUpdateAdminMaintenance(
    makeRequest("/api/admin/settings/maintenance", {
      method: "POST",
      json: {
        expected_version: 1,
        bi_enabled: false,
        bi_message: DEFAULT_MAINTENANCE_MESSAGE,
        portal_enabled: false,
        portal_message: DEFAULT_MAINTENANCE_MESSAGE,
      },
    }),
    deps,
  );
  assert.equal(conflictRes.status, 409);
  const conflictJson = await conflictRes.json();
  assert.equal(conflictJson.ok, false);
  assert.equal(conflictJson.code, "ORG_MAINTENANCE_VERSION_CONFLICT");
  assert.equal(conflictJson.current_version, 2);
  assert.match(conflictJson.message, /v2/);
});

test("server-maintenance caches for 1500ms, invalidates immediately, and fails safe on missing schema/boot", async () => {
  invalidateMaintenanceModeCache();

  // Cold boot failure -> fails safe to disabled
  const fallback = await getServerMaintenanceState({
    loadFromRepository: async () => {
      throw new Error("DB down on boot");
    },
  });
  assert.deepEqual(fallback, DEFAULT_ORG_MAINTENANCE_STATE);

  let fakeNow = 20_000;
  let calls = 0;
  const loader = async () => {
    calls += 1;
    return {
      ...DEFAULT_ORG_MAINTENANCE_STATE,
      biEnabled: true,
      biMessage: `Maintenance-${calls}`,
      version: calls,
    };
  };

  const first = await getServerMaintenanceState({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(first.biMessage, "Maintenance-1");
  assert.equal(calls, 1);

  fakeNow += 1_499;
  const cached = await getServerMaintenanceState({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(cached.biMessage, "Maintenance-1");
  assert.equal(calls, 1);

  fakeNow += 1;
  const expired = await getServerMaintenanceState({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(expired.biMessage, "Maintenance-2");
  assert.equal(calls, 2);

  invalidateMaintenanceModeCache();
  assert.equal(
    globalThis[Symbol.for("mini-bi.org-maintenance-cache.v1")]?.cachedEntry,
    null,
  );
  const afterInvalidate = await getServerMaintenanceState({
    now: () => fakeNow,
    loadFromRepository: loader,
  });
  assert.equal(afterInvalidate.biMessage, "Maintenance-3");
  assert.equal(calls, 3);

  // Schema-absent error classification check
  assert.equal(
    classifyMaintenanceRpcError({
      code: "PGRST202",
      message: "Could not find the function public.org_maintenance_get_public_v1",
    }).schemaAbsent,
    true,
  );
  invalidateMaintenanceModeCache();
});
