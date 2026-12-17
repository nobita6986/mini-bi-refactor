/**
 * PGlite database acceptance & security test suite for:
 *   `supabase/migrations/20261204120000_org_appearance_and_branding.sql`
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const MIGRATION_DIR = path.resolve("supabase/migrations");
const TARGET_MIGRATION = "20261204120000_org_appearance_and_branding.sql";

const TABLES = [
  "org_branding_assets",
  "org_branding_revisions",
  "org_branding_state",
  "org_theme_settings",
  "user_appearance_preferences",
];

const PUBLIC_SERVICE_RPCS = [
  "public.org_appearance_get_public_v1()",
  "public.org_branding_get_asset_v1(uuid)",
  "public.org_branding_get_admin_asset_v1(uuid,uuid)",
  "public.org_appearance_admin_get_v1(uuid)",
  "public.org_branding_register_asset_v1(uuid,uuid,text,text,text,integer,integer,integer,text)",
  "public.org_branding_save_revision_v1(uuid,integer,text,text,uuid,uuid)",
  "public.org_branding_save_revision_v2(uuid,integer,text,text,uuid,uuid,text,text,text)",
  "public.org_branding_restore_revision_v1(uuid,integer,uuid)",
  "public.org_branding_delete_revision_v1(uuid,integer,uuid)",
  "public.branding_revisions_before_v1(uuid,text,integer)",
  "public.org_theme_settings_save_v1(uuid,integer,text,text[],boolean)",
  "public.org_theme_layout_settings_save_v3(uuid,integer,text,text,text[],boolean,boolean)",
  "public.user_appearance_preferences_get_v1(uuid,uuid)",
  "public.user_appearance_preferences_save_v1(uuid,uuid,text,text,text,text[])",
];

const INTERNAL_HELPERS = [
  "public.org_appearance__internal_assert_admin_actor(uuid)",
];

const AUTH_PROLOGUE = `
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
`;

let seq = 1;
function nextUuid() {
  const hex = (seq++).toString(16).padStart(12, "0");
  return `99000000-0000-4000-8000-${hex}`;
}

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function stripOuterTransaction(sql) {
  return sql.replace(/^\s*begin;\s*/i, "").replace(/\s*commit;\s*$/i, "");
}

async function createHeadDatabase() {
  const db = new PGlite();
  await db.exec(AUTH_PROLOGUE);
  const names = (await readdir(MIGRATION_DIR))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const name of names) {
    await db.exec(await readFile(path.join(MIGRATION_DIR, name), "utf8"));
  }
  return db;
}

async function seedUser(db, { displayName, groupCode, enabled = true, authzManaged = true }) {
  const authSubject = nextUuid();
  const appUserId = nextUuid();
  await db.query(
    `insert into auth.users (id, email) values ($1::uuid, $2)`,
    [authSubject, `${appUserId}@hrpartner.local`],
  );
  await db.query(
    `insert into public.direct_entry_app_users
       (app_user_id, auth_subject, display_name, enabled, authz_managed)
     values ($1::uuid, $2::uuid, $3, $4, $5)`,
    [appUserId, authSubject, displayName, enabled, authzManaged],
  );
  if (groupCode) {
    const { rows } = await db.query(
      `select group_id from public.authz_user_groups where code = $1`,
      [groupCode],
    );
    assert.equal(rows.length, 1, `missing group ${groupCode}`);
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, reason)
       values ($1::uuid, $2::uuid, 'org-appearance test seed')`,
      [rows[0].group_id, appUserId],
    );
  }
  return { authSubject, appUserId, displayName };
}

test("org appearance migration enforces FORCE RLS, table ACLs, RPC ACLs, and atomic rollback", async () => {
  const db = await createHeadDatabase();

  // Verify RLS + FORCE RLS + 0 permissive policies + 0 grants on all 4 tables
  for (const table of TABLES) {
    const { rows: classRows } = await db.query(
      `select c.relrowsecurity, c.relforcerowsecurity,
              (select count(*)::int from pg_policy p where p.polrelid = c.oid) as policy_count
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = $1`,
      [table],
    );
    assert.equal(classRows.length, 1);
    assert.equal(classRows[0].relrowsecurity, true, `${table} RLS enabled`);
    assert.equal(classRows[0].relforcerowsecurity, true, `${table} FORCE RLS enabled`);
    assert.equal(classRows[0].policy_count, 0, `${table} has 0 permissive policies`);

    for (const role of ["public", "anon", "authenticated", "service_role"]) {
      for (const priv of ["SELECT", "INSERT", "UPDATE", "DELETE"]) {
        const { rows: privRows } = await db.query(
          `select has_table_privilege($1, $2, $3) as allowed`,
          [role, `public.${table}`, priv],
        );
        assert.equal(privRows[0].allowed, false, `${role} lacks ${priv} on ${table}`);
      }
    }
  }

  // Verify public RPCs: SECURITY DEFINER, locked search_path, service_role ONLY
  for (const sig of PUBLIC_SERVICE_RPCS) {
    const { rows } = await db.query(
      `select p.prosecdef,
              p.proconfig,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
              pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec
         from pg_catalog.pg_proc p
        where p.oid = $1::pg_catalog.regprocedure`,
      [sig],
    );
    assert.equal(rows.length, 1, `missing RPC ${sig}`);
    assert.equal(rows[0].prosecdef, true, `${sig} is SECURITY DEFINER`);
    assert.deepEqual(rows[0].proconfig, ["search_path=pg_catalog, public"]);
    assert.equal(rows[0].svc_exec, true, `${sig} executable by service_role`);
    assert.equal(rows[0].anon_exec, false, `${sig} denied to anon`);
    assert.equal(rows[0].auth_exec, false, `${sig} denied to authenticated`);
    assert.equal(rows[0].pub_exec, false, `${sig} denied to PUBLIC`);
  }

  // Verify internal helpers revoked from all roles including service_role
  for (const sig of INTERNAL_HELPERS) {
    const { rows } = await db.query(
      `select p.prosecdef,
              p.proconfig,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
              pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec
         from pg_catalog.pg_proc p
        where p.oid = $1::pg_catalog.regprocedure`,
      [sig],
    );
    assert.equal(rows.length, 1, `missing helper ${sig}`);
    assert.equal(rows[0].prosecdef, true);
    assert.deepEqual(rows[0].proconfig, ["search_path=pg_catalog, public"]);
    assert.equal(rows[0].svc_exec, false);
    assert.equal(rows[0].anon_exec, false);
    assert.equal(rows[0].auth_exec, false);
    assert.equal(rows[0].pub_exec, false);
  }

  // Verify standalone migration works in an empty DB and rolls back atomically
  const standaloneDb = new PGlite();
  await standaloneDb.exec(AUTH_PROLOGUE);
  const rawSql = await readFile(path.join(MIGRATION_DIR, TARGET_MIGRATION), "utf8");
  await standaloneDb.exec("begin");
  await standaloneDb.exec(stripOuterTransaction(rawSql));
  await standaloneDb.exec("rollback");
  const { rows: afterRollback } = await standaloneDb.query(
    `select to_regclass('public.org_branding_state') as tbl`,
  );
  assert.equal(afterRollback[0].tbl, null, "rollback leaves zero objects");

  await standaloneDb.exec(rawSql);
  const { rows: pubRows } = await standaloneDb.query(
    `select public.org_appearance_get_public_v1() as payload`,
  );
  assert.equal(pubRows[0].payload.branding.brand_name, "HRPartner");
  assert.equal(pubRows[0].payload.branding.app_title, "Hệ thống báo cáo HRP");
  assert.equal(pubRows[0].payload.theme.default_theme_id, "hr-partner");

  const { rows: pubAssetRows } = await standaloneDb.query(
    `select public.org_branding_get_asset_v1($1::uuid) as asset`,
    [nextUuid()],
  );
  assert.equal(pubAssetRows[0].asset, null);

  // Fail-closed: without direct_entry_app_users / authz helper, ALL admin RPCs raise 42501
  const actorUuid = nextUuid();
  for (const [sql, params] of [
    [`select public.org_appearance_admin_get_v1($1::uuid)`, [actorUuid]],
    [`select public.org_branding_get_admin_asset_v1($1::uuid, $2::uuid)`, [actorUuid, nextUuid()]],
    [
      `select public.org_branding_register_asset_v1($1::uuid, $2::uuid, 'logo', 'k', 'image/png', 100, 32, 32, $3)`,
      [actorUuid, nextUuid(), sha256Hex("x")],
    ],
    [`select public.org_branding_save_revision_v1($1::uuid, 1, 'X', 'Y', null, null)`, [actorUuid]],
    [`select public.org_branding_restore_revision_v1($1::uuid, 1, $2::uuid)`, [actorUuid, nextUuid()]],
    [`select public.org_theme_settings_save_v1($1::uuid, 1, 'hr-partner', $2::text[], true)`, [actorUuid, ["hr-partner"]]],
  ]) {
    await assert.rejects(
      standaloneDb.query(sql, params),
      (err) => err.code === "42501" && err.message.includes("APPEARANCE_FORBIDDEN"),
      `standalone DB must fail closed on ${sql}`,
    );
  }
});

test("branding save/restore and theme save remain strictly independent and enforce optimistic locking", async () => {
  const db = await createHeadDatabase();
  const fullAdmin = await seedUser(db, {
    displayName: "System Owner",
    groupCode: "SYSTEM_ADMIN",
  });
  const hrOperator = await seedUser(db, {
    displayName: "HR Operator",
    groupCode: "HR_CATALOG_OPERATOR",
  });
  const disabledAdmin = await seedUser(db, {
    displayName: "Disabled Admin",
    groupCode: "SYSTEM_ADMIN",
    enabled: false,
  });

  // 1. Seeded defaults
  const { rows: initialRows } = await db.query(
    `select public.org_appearance_get_public_v1() as payload`,
  );
  const initial = initialRows[0].payload;
  assert.equal(initial.branding.brand_name, "HRPartner");
  assert.equal(initial.branding.app_title, "Hệ thống báo cáo HRP");
  assert.equal(initial.branding.revision_number, 1);
  assert.equal(initial.branding.version, 1);
  assert.equal(initial.theme.default_theme_id, "hr-partner");
  assert.equal(initial.theme.enabled_theme_ids.length, 6);
  assert.equal(initial.theme.allow_user_theme_override, true);
  assert.equal(initial.theme.version, 1);

  // 2. Non-Full-Admin & disabled admin fail closed on admin RPCs (42501)
  for (const denied of [hrOperator.appUserId, disabledAdmin.appUserId, nextUuid()]) {
    await assert.rejects(
      db.query(`select public.org_appearance_admin_get_v1($1::uuid)`, [denied]),
      (err) => err.code === "42501",
    );
  }

  // 3. Register draft logo + favicon assets (NOT yet active/published)
  const logoId = nextUuid();
  const logoSha = sha256Hex("logo-bytes");
  const { rows: logoAssetRows } = await db.query(
    `select public.org_branding_register_asset_v1($1::uuid, $2::uuid, 'logo', $3, 'image/png', 1024, 240, 64, $4) as asset`,
    [fullAdmin.appUserId, logoId, `preview/org-branding/logo/${logoId}.png`, logoSha],
  );
  assert.equal(logoAssetRows[0].asset.asset_id, logoId);

  const favId = nextUuid();
  const favSha = sha256Hex("fav-bytes");
  await db.query(
    `select public.org_branding_register_asset_v1($1::uuid, $2::uuid, 'favicon', $3, 'image/x-icon', 512, 32, 32, $4)`,
    [fullAdmin.appUserId, favId, `preview/org-branding/favicon/${favId}.ico`, favSha],
  );

  // Draft asset MUST NOT be visible via public RPC before apply
  const { rows: draftPublicLookup } = await db.query(
    `select public.org_branding_get_asset_v1($1::uuid) as asset`,
    [logoId],
  );
  assert.equal(draftPublicLookup[0].asset, null, "draft asset must return null from public asset RPC");

  // Draft asset IS visible via admin RPC for Full Admin, and denied (42501) for HR Operator
  const { rows: draftAdminLookup } = await db.query(
    `select public.org_branding_get_admin_asset_v1($1::uuid, $2::uuid) as asset`,
    [fullAdmin.appUserId, logoId],
  );
  assert.equal(draftAdminLookup[0].asset.sha256, logoSha);

  await assert.rejects(
    db.query(
      `select public.org_branding_get_admin_asset_v1($1::uuid, $2::uuid)`,
      [hrOperator.appUserId, logoId],
    ),
    (err) => err.code === "42501",
  );

  // 4. Save branding Revision #2 -> increments branding version only; theme stays version 1
  const { rows: savedBrandingRows } = await db.query(
    `select public.org_branding_save_revision_v1($1::uuid, 1, 'Acme Corp BI', 'Acme Reporting Portal', $2::uuid, $3::uuid) as payload`,
    [fullAdmin.appUserId, logoId, favId],
  );
  const savedBranding = savedBrandingRows[0].payload;

  // Applied asset IS now visible via public RPC
  const { rows: publishedLookup } = await db.query(
    `select public.org_branding_get_asset_v1($1::uuid) as asset`,
    [logoId],
  );
  assert.equal(publishedLookup[0].asset.sha256, logoSha);
  assert.equal(savedBranding.branding.brand_name, "Acme Corp BI");
  assert.equal(savedBranding.branding.app_title, "Acme Reporting Portal");
  assert.equal(savedBranding.branding.logo_asset_id, logoId);
  assert.equal(savedBranding.branding.favicon_asset_id, favId);
  assert.equal(savedBranding.branding.revision_number, 2);
  assert.equal(savedBranding.branding.version, 2);
  assert.equal(savedBranding.theme.version, 1, "branding save must not mutate theme version");
  assert.equal(savedBranding.theme.default_theme_id, "hr-partner");
  assert.equal(savedBranding.revisions.length, 2);
  assert.equal(savedBranding.revisions[0].revision_number, 2);
  assert.equal(savedBranding.revisions[0].is_active, true);
  assert.equal(savedBranding.revisions[0].created_by_name, "System Owner");
  assert.equal(savedBranding.revisions[1].revision_number, 1);
  assert.equal(savedBranding.revisions[1].is_active, false);

  // 5. Stale branding version throws PT409 with current version
  await assert.rejects(
    db.query(
      `select public.org_branding_save_revision_v1($1::uuid, 1, 'Stale', 'Stale', null, null)`,
      [fullAdmin.appUserId],
    ),
    (err) => err.code === "PT409" && err.message.includes("ORG_BRANDING_VERSION_CONFLICT:2"),
  );

  // 6. Save theme settings -> increments theme version only; branding stays version 2
  const { rows: savedThemeRows } = await db.query(
    `select public.org_theme_settings_save_v1($1::uuid, 1, 'royal-navy', $2::text[], false) as payload`,
    [fullAdmin.appUserId, ["royal-navy", "ocean-trust"]],
  );
  const savedTheme = savedThemeRows[0].payload;
  assert.equal(savedTheme.theme.default_theme_id, "royal-navy");
  assert.deepEqual(savedTheme.theme.enabled_theme_ids, ["royal-navy", "ocean-trust"]);
  assert.equal(savedTheme.theme.allow_user_theme_override, false);
  assert.equal(savedTheme.theme.version, 2);
  assert.equal(savedTheme.branding.version, 2, "theme save must not mutate branding version");
  assert.equal(savedTheme.branding.brand_name, "Acme Corp BI");

  // 7. Stale theme version throws PT409 with current version
  await assert.rejects(
    db.query(
      `select public.org_theme_settings_save_v1($1::uuid, 1, 'hr-partner', $2::text[], true)`,
      [fullAdmin.appUserId, ["hr-partner"]],
    ),
    (err) => err.code === "PT409" && err.message.includes("ORG_THEME_VERSION_CONFLICT:2"),
  );

  // 8. Invalid theme constraint (default not in enabled) rejected with 22023
  await assert.rejects(
    db.query(
      `select public.org_theme_settings_save_v1($1::uuid, 2, 'hr-partner', $2::text[], true)`,
      [fullAdmin.appUserId, ["royal-navy"]],
    ),
    (err) => err.code === "22023",
  );

  // 9. Restore Revision #1 -> creates Revision #3 cloning #1, theme stays untouched at version 2!
  const rev1Id = savedBranding.revisions[1].revision_id;
  const { rows: restoredRows } = await db.query(
    `select public.org_branding_restore_revision_v1($1::uuid, 2, $2::uuid) as payload`,
    [fullAdmin.appUserId, rev1Id],
  );
  const restored = restoredRows[0].payload;
  assert.equal(restored.branding.brand_name, "HRPartner");
  assert.equal(restored.branding.app_title, "Hệ thống báo cáo HRP");
  assert.equal(restored.branding.logo_asset_id, null);
  assert.equal(restored.branding.favicon_asset_id, null);
  assert.equal(restored.branding.revision_number, 3);
  assert.equal(restored.branding.version, 3);
  assert.equal(restored.revisions[0].source_revision_id, rev1Id);
  assert.equal(restored.theme.version, 2, "branding restore must not mutate theme version");
  assert.equal(restored.theme.default_theme_id, "royal-navy");
  assert.equal(restored.theme.allow_user_theme_override, false);

  // Unpublished historical asset must return null from public RPC again, while remaining readable via admin RPC
  const { rows: afterRestorePublic } = await db.query(
    `select public.org_branding_get_asset_v1($1::uuid) as asset`,
    [logoId],
  );
  assert.equal(afterRestorePublic[0].asset, null, "unpublished historical asset must return null from public RPC");
  const { rows: afterRestoreAdmin } = await db.query(
    `select public.org_branding_get_admin_asset_v1($1::uuid, $2::uuid) as asset`,
    [fullAdmin.appUserId, logoId],
  );
  assert.equal(afterRestoreAdmin[0].asset.sha256, logoSha);

  // 10. Nonexistent revision fails cleanly
  await assert.rejects(
    db.query(
      `select public.org_branding_restore_revision_v1($1::uuid, 3, $2::uuid)`,
      [fullAdmin.appUserId, nextUuid()],
    ),
    (err) => err.code === "P0002" && err.message.includes("BRANDING_REVISION_NOT_FOUND"),
  );
});

test("migration 20261217190000 supports white-label identity, allow_user_layout_override, v1 compat, and restore", async () => {
  const db = await createHeadDatabase();
  const fullAdmin = await seedUser(db, {
    displayName: "System Owner",
    groupCode: "SYSTEM_ADMIN",
  });

  const { rows: [init] } = await db.query(`select public.org_appearance_get_public_v1() as payload`);
  assert.equal(init.payload.branding.short_name, "HRP");
  assert.equal(init.payload.branding.company_legal_name, "HRPartner");
  assert.equal(init.payload.branding.support_hotline, "0366 060 116");
  assert.equal(init.payload.theme.allow_user_layout_override, true);

  const { rows: [saved] } = await db.query(
    `select public.org_branding_save_revision_v2($1::uuid, 1, 'AcmeStaff', 'Acme BI', null, null, 'ACME', 'Acme Staffing JSC', '1900 8888') as payload`,
    [fullAdmin.appUserId],
  );
  assert.equal(saved.payload.branding.short_name, "ACME");
  assert.equal(saved.payload.branding.company_legal_name, "Acme Staffing JSC");
  assert.equal(saved.payload.branding.support_hotline, "1900 8888");
  const rev2Id = saved.payload.revisions[0].revision_id;
  const rev1Id = saved.payload.revisions[1].revision_id;

  // Legacy v1 call preserves active white-label identity columns.
  const { rows: [v1Saved] } = await db.query(
    `select public.org_branding_save_revision_v1($1::uuid, 2, 'AcmeStaff v2', 'Acme BI v2', null, null) as payload`,
    [fullAdmin.appUserId],
  );
  assert.equal(v1Saved.payload.branding.short_name, "ACME");
  assert.equal(v1Saved.payload.branding.company_legal_name, "Acme Staffing JSC");
  assert.equal(v1Saved.payload.branding.support_hotline, "1900 8888");

  // Validation rejects empty/overlong/control-char identity fields.
  for (const args of [
    ["", "Legal", ""],
    ["x".repeat(25), "Legal", ""],
    ["AC\u0007ME", "Legal", ""],
    ["ACME", "", ""],
    ["ACME", "x".repeat(161), ""],
    ["ACME", "Legal", "1".repeat(33)],
    ["ACME", "Legal", "1900\u0007"],
  ]) {
    await assert.rejects(
      db.query(
        `select public.org_branding_save_revision_v2($1::uuid, 3, 'Acme', 'Acme BI', null, null, $2, $3, $4)`,
        [fullAdmin.appUserId, ...args],
      ),
      (err) => err.code === "22023",
    );
  }

  // Restore rev 1 then rev 2 verifies all 3 identity columns are cloned.
  const { rows: [r1] } = await db.query(
    `select public.org_branding_restore_revision_v1($1::uuid, 3, $2::uuid) as payload`,
    [fullAdmin.appUserId, rev1Id],
  );
  assert.equal(r1.payload.branding.short_name, "HRP");
  assert.equal(r1.payload.branding.company_legal_name, "HRPartner");
  assert.equal(r1.payload.branding.support_hotline, "0366 060 116");

  const { rows: [r2] } = await db.query(
    `select public.org_branding_restore_revision_v1($1::uuid, 4, $2::uuid) as payload`,
    [fullAdmin.appUserId, rev2Id],
  );
  assert.equal(r2.payload.branding.short_name, "ACME");
  assert.equal(r2.payload.branding.company_legal_name, "Acme Staffing JSC");
  assert.equal(r2.payload.branding.support_hotline, "1900 8888");

  // Theme v3 toggles allow_user_layout_override and preserves when null.
  const { rows: [t1] } = await db.query(
    `select public.org_theme_layout_settings_save_v3($1::uuid, 1, 'sidebar', 'hr-partner', $2::text[], true, false) as payload`,
    [fullAdmin.appUserId, ["hr-partner"]],
  );
  assert.equal(t1.payload.theme.layout_id, "sidebar");
  assert.equal(t1.payload.theme.allow_user_layout_override, false);

  const { rows: [t2] } = await db.query(
    `select public.org_theme_layout_settings_save_v3($1::uuid, 2, 'topnav', 'hr-partner', $2::text[], false, null) as payload`,
    [fullAdmin.appUserId, ["hr-partner"]],
  );
  assert.equal(t2.payload.theme.allow_user_layout_override, false);

  // Atomic rollback check on standalone chain.
  const rb = new PGlite();
  await rb.exec(AUTH_PROLOGUE);
  for (const name of [
    "20261204120000_org_appearance_and_branding.sql",
    "20261204220000_org_layout_and_skin_packages.sql",
    "20261204230000_public_jobs_portal_branding.sql",
    "20261205090000_branding_revision_delete.sql",
  ]) {
    await rb.exec(await readFile(path.join(MIGRATION_DIR, name), "utf8"));
  }
  const migSql = await readFile(
    path.join(MIGRATION_DIR, "20261217190000_personal_layout_and_whitelabel_branding.sql"),
    "utf8",
  );
  assert.equal(migSql.includes("\r"), false, "migration #363 must use strict LF");
  await rb.exec("begin");
  await rb.exec(stripOuterTransaction(migSql));
  await rb.exec("rollback");
  const { rows: colsAfter } = await rb.query(
    `select column_name from information_schema.columns where table_schema = 'public' and table_name = 'org_theme_settings' and column_name = 'allow_user_layout_override'`,
  );
  assert.equal(colsAfter.length, 0);
});

test("migration 20261217204500 syncs personal appearance preferences per app_user_id, isolates accounts, and rejects Partner/Worker/disabled", async () => {
  // Verify migration 20261217190000 checksum untouched and 20261217204500 has 0 CR / 0 '@'
  const m363Bytes = await readFile(
    path.join(MIGRATION_DIR, "20261217190000_personal_layout_and_whitelabel_branding.sql"),
  );
  assert.equal(
    createHash("sha256").update(m363Bytes).digest("hex"),
    "53214a80a312820f831b6ad6e60a121943cf7d5f1a89f8aa8ff8e1cc6813b75b",
    "migration 20261217190000 checksum must remain identical to UAT",
  );
  const m364Bytes = await readFile(
    path.join(MIGRATION_DIR, "20261217204500_user_personal_appearance_preferences.sql"),
  );
  assert.equal(m364Bytes.includes(13), false, "migration 20261217204500 must have 0 CR bytes");
  assert.equal(m364Bytes.includes(64), false, "migration 20261217204500 must have 0 '@' characters");

  const db = await createHeadDatabase();
  const acc1 = await seedUser(db, {
    displayName: "Internal Staff 1",
    groupCode: "HR_CATALOG_OPERATOR",
  });
  const acc2 = await seedUser(db, {
    displayName: "Internal Staff 2",
    groupCode: "HR_CATALOG_OPERATOR",
  });
  const disabledUser = await seedUser(db, {
    displayName: "Disabled Staff",
    groupCode: "HR_CATALOG_OPERATOR",
    enabled: false,
  });
  const partnerUser = await seedUser(db, {
    displayName: "Partner Vendor User",
  });
  await db.query(
    `insert into public.vendors (vendor_id, display_name) values ('VND_PREF_TEST', 'Vendor Pref Test')`,
  );
  await db.query(
    `update public.partner_accounts
        set app_user_id = $1::uuid,
            username = 'vnd_pref_test',
            account_state = 'ACTIVE_MUST_CHANGE_PASSWORD',
            activated_at = now(),
            must_change_password = true
      where vendor_id = 'VND_PREF_TEST'`,
    [partnerUser.appUserId],
  );

  const workerUser = await seedUser(db, {
    displayName: "Worker Portal User",
  });
  await db.query(
    `insert into public.worker_accounts (
       cccd_normalized, cccd_last4, internal_login_code, app_user_id,
       display_name, account_state, activated_at
     ) values (
       '088200001234', '1234', 'nld_0123456789abcdef0123456789abcdef', $1::uuid,
       'Worker Portal User', 'ACTIVE', now()
     )`,
    [workerUser.appUserId],
  );

  // 1. Fresh Account 1 reads default preferences with found=false
  const { rows: [acc1Init] } = await db.query(
    `select public.user_appearance_preferences_get_v1($1::uuid, $2::uuid) as res`,
    [acc1.authSubject, acc1.appUserId],
  );
  assert.deepEqual(acc1Init.res, {
    found: false,
    layout_preference: "system",
    color_mode_preference: "system",
    theme_id: null,
    hidden_theme_ids: [],
  });

  // 2. Account 1 saves preferences (duplicates, control chars, and active theme_id filtered from hidden_theme_ids)
  const { rows: [acc1Saved] } = await db.query(
    `select public.user_appearance_preferences_save_v1($1::uuid, $2::uuid, 'sidebar', 'dark', 'emerald-growth', $3::text[]) as res`,
    [
      acc1.authSubject,
      acc1.appUserId,
      ["violet-future", "emerald-growth", "violet-future", "bad\u0007item", "  "],
    ],
  );
  assert.deepEqual(acc1Saved.res, {
    found: true,
    layout_preference: "sidebar",
    color_mode_preference: "dark",
    theme_id: "emerald-growth",
    hidden_theme_ids: ["violet-future"],
  });

  // 3. Reading Account 1 from "another machine / browser" returns exact saved state 100%
  const { rows: [acc1FromMachineB] } = await db.query(
    `select public.user_appearance_preferences_get_v1($1::uuid, $2::uuid) as res`,
    [acc1.authSubject, acc1.appUserId],
  );
  assert.deepEqual(acc1FromMachineB.res, {
    found: true,
    layout_preference: "sidebar",
    color_mode_preference: "dark",
    theme_id: "emerald-growth",
    hidden_theme_ids: ["violet-future"],
  });

  // 4. Account 2 reads default 'system' with zero leakage from Account 1
  const { rows: [acc2Read] } = await db.query(
    `select public.user_appearance_preferences_get_v1($1::uuid, $2::uuid) as res`,
    [acc2.authSubject, acc2.appUserId],
  );
  assert.deepEqual(acc2Read.res, {
    found: false,
    layout_preference: "system",
    color_mode_preference: "system",
    theme_id: null,
    hidden_theme_ids: [],
  });

  // 5. Account 2 saves its own preferences without affecting Account 1
  await db.query(
    `select public.user_appearance_preferences_save_v1($1::uuid, $2::uuid, 'topnav', 'light', 'royal-navy', $3::text[])`,
    [acc2.authSubject, acc2.appUserId, ["ocean-trust"]],
  );
  const { rows: [acc1StillIntact] } = await db.query(
    `select public.user_appearance_preferences_get_v1($1::uuid, $2::uuid) as res`,
    [acc1.authSubject, acc1.appUserId],
  );
  assert.equal(acc1StillIntact.res.theme_id, "emerald-growth");
  assert.equal(acc1StillIntact.res.layout_preference, "sidebar");

  // 6. Partner, Worker, disabled user, and cross-account spoofing are rejected with 42501 on save and return found=false on get
  for (const [sub, uid, label] of [
    [partnerUser.authSubject, partnerUser.appUserId, "Partner"],
    [workerUser.authSubject, workerUser.appUserId, "Worker"],
    [disabledUser.authSubject, disabledUser.appUserId, "Disabled"],
    [acc1.authSubject, acc2.appUserId, "Cross-account spoof"],
    [null, acc1.appUserId, "Null auth_subject"],
  ]) {
    await assert.rejects(
      db.query(
        `select public.user_appearance_preferences_save_v1($1::uuid, $2::uuid, 'sidebar', 'dark', 'ocean-trust', array[]::text[])`,
        [sub, uid],
      ),
      (err) => err.code === "42501" && err.message.includes("APPEARANCE_PREFERENCES_FORBIDDEN"),
      `${label} must be rejected with 42501`,
    );
    const { rows: [deniedGet] } = await db.query(
      `select public.user_appearance_preferences_get_v1($1::uuid, $2::uuid) as res`,
      [sub, uid],
    );
    assert.equal(deniedGet.res.found, false, `${label} get must return found=false`);
    assert.equal(deniedGet.res.layout_preference, "system");
    assert.equal(deniedGet.res.theme_id, null);
  }

  // 7. Invalid inputs reject with 22023
  for (const [lay, mode, thm, hid] of [
    ["floating", "system", null, []],
    ["system", "sepia", null, []],
    ["system", "system", "   ", []],
    ["system", "system", "bad\u0007theme", []],
    ["system", "system", "x".repeat(65), []],
    ["system", "system", null, Array.from({ length: 65 }, (_, i) => `t-${i}`)],
  ]) {
    await assert.rejects(
      db.query(
        `select public.user_appearance_preferences_save_v1($1::uuid, $2::uuid, $3, $4, $5, $6::text[])`,
        [acc1.authSubject, acc1.appUserId, lay, mode, thm, hid],
      ),
      (err) => err.code === "22023" && err.message.includes("APPEARANCE_PREFERENCES_INVALID"),
    );
  }
});
