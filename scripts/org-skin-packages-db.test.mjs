/**
 * PGlite database acceptance & security test suite for:
 *   `supabase/migrations/20261204220000_org_layout_and_skin_packages.sql`
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const MIGRATION_DIR = path.resolve("supabase/migrations");
const TARGET_MIGRATION = "20261204220000_org_layout_and_skin_packages.sql";

const TABLES = [
  "org_branding_assets",
  "org_branding_revisions",
  "org_branding_state",
  "org_theme_settings",
  "org_skin_packages",
];

const SERVICE_RPCS = [
  "public.org_appearance_get_public_v1()",
  "public.org_branding_get_asset_v1(uuid)",
  "public.org_branding_get_admin_asset_v1(uuid,uuid)",
  "public.org_appearance_admin_get_v1(uuid)",
  "public.org_branding_register_asset_v1(uuid,uuid,text,text,text,integer,integer,integer,text)",
  "public.org_theme_settings_save_v1(uuid,integer,text,text[],boolean)",
  "public.org_theme_layout_settings_save_v2(uuid,integer,text,text,text[],boolean)",
  "public.org_skin_package_install_v1(uuid,text,integer,text,text[],jsonb,uuid)",
  "public.org_skin_package_delete_v1(uuid,integer,text)",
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
  return `aa000000-0000-4000-8000-${hex}`;
}

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function stripOuterTransaction(sql) {
  return sql.replace(/^\s*begin;\s*/i, "").replace(/\s*commit;\s*$/i, "");
}

function sampleManifest(id = "ocean-custom", layouts = ["topnav", "sidebar"]) {
  return {
    schemaVersion: 1,
    id,
    name: "Ocean Custom",
    supportedLayouts: layouts,
    tokens: {
      light: {
        bg: "#f8fafc",
        fg: "#0f172a",
        surface: "#ffffff",
        muted: "#475569",
        border: "#cbd5e1",
        primary: "#0369a1",
        secondary: "#0f766e",
        accent: "#2563eb",
        ring: "#0369a1",
        tooltip: "#ffffff",
        onPrimary: "#ffffff",
        chart: [
          "#0369a1",
          "#0891b2",
          "#0f766e",
          "#2563eb",
          "#65a30d",
          "#9333ea",
          "#d97706",
          "#475569",
        ],
      },
      dark: {
        bg: "#0b1220",
        fg: "#e2e8f0",
        surface: "#0f172a",
        muted: "#94a3b8",
        border: "#1e293b",
        primary: "#38bdf8",
        secondary: "#2dd4bf",
        accent: "#60a5fa",
        ring: "#38bdf8",
        tooltip: "#1e293b",
        onPrimary: "#0f172a",
        chart: [
          "#38bdf8",
          "#22d3ee",
          "#2dd4bf",
          "#60a5fa",
          "#a3e635",
          "#c084fc",
          "#fbbf24",
          "#94a3b8",
        ],
      },
    },
  };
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

async function seedUser(db, { displayName, groupCode, enabled = true }) {
  const authSubject = nextUuid();
  const appUserId = nextUuid();
  await db.query(
    `insert into auth.users (id, email) values ($1::uuid, $2)`,
    [authSubject, `${appUserId}@hrpartner.local`],
  );
  await db.query(
    `insert into public.direct_entry_app_users
       (app_user_id, auth_subject, display_name, enabled, authz_managed)
     values ($1::uuid, $2::uuid, $3, $4, true)`,
    [appUserId, authSubject, displayName, enabled],
  );
  const { rows } = await db.query(
    `select group_id from public.authz_user_groups where code = $1`,
    [groupCode],
  );
  assert.equal(rows.length, 1);
  await db.query(
    `insert into public.authz_user_group_members (group_id, app_user_id, reason)
     values ($1::uuid, $2::uuid, 'skin-packages test seed')`,
    [rows[0].group_id, appUserId],
  );
  return { authSubject, appUserId, displayName };
}

test("org layout & skin packages migration enforces FORCE RLS, ACLs, and atomic rollback", async () => {
  const db = await createHeadDatabase();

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
    assert.equal(classRows[0].relrowsecurity, true);
    assert.equal(classRows[0].relforcerowsecurity, true);
    assert.equal(classRows[0].policy_count, 0);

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

  for (const sig of SERVICE_RPCS) {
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
    assert.equal(rows[0].svc_exec, true);
    assert.equal(rows[0].anon_exec, false);
    assert.equal(rows[0].auth_exec, false);
    assert.equal(rows[0].pub_exec, false);
  }

  // Atomic rollback check after base appearance migration
  const rollbackDb = new PGlite();
  await rollbackDb.exec(AUTH_PROLOGUE);
  await rollbackDb.exec(
    await readFile(
      path.join(MIGRATION_DIR, "20261204120000_org_appearance_and_branding.sql"),
      "utf8",
    ),
  );
  const targetSql = await readFile(path.join(MIGRATION_DIR, TARGET_MIGRATION), "utf8");
  await rollbackDb.exec("begin");
  await rollbackDb.exec(stripOuterTransaction(targetSql));
  await rollbackDb.exec("rollback");
  const { rows: afterRb } = await rollbackDb.query(
    `select to_regclass('public.org_skin_packages') as tbl`,
  );
  assert.equal(afterRb[0].tbl, null, "rollback leaves no org_skin_packages table");
});

test("skin install, raster asset visibility, layout+theme v2 save, and delete lifecycle", async () => {
  const db = await createHeadDatabase();
  const fullAdmin = await seedUser(db, {
    displayName: "System Owner",
    groupCode: "SYSTEM_ADMIN",
  });
  const hrOperator = await seedUser(db, {
    displayName: "HR Operator",
    groupCode: "HR_CATALOG_OPERATOR",
  });

  // 1. Default public payload includes layout_id='topnav' and skins=[]
  const { rows: initRows } = await db.query(
    `select public.org_appearance_get_public_v1() as payload`,
  );
  assert.equal(initRows[0].payload.theme.layout_id, "topnav");
  assert.deepEqual(initRows[0].payload.skins, []);

  // 2. Non-Full-Admin rejected (42501) on v2, install, delete
  for (const [sql, params] of [
    [
      `select public.org_theme_layout_settings_save_v2($1::uuid, 1, 'sidebar', 'hr-partner', $2::text[], true)`,
      [hrOperator.appUserId, ["hr-partner"]],
    ],
    [
      `select public.org_skin_package_install_v1($1::uuid, 'ocean-custom', 1, 'Ocean Custom', $2::text[], $3::jsonb, null)`,
      [hrOperator.appUserId, ["topnav"], JSON.stringify(sampleManifest())],
    ],
    [
      `select public.org_skin_package_delete_v1($1::uuid, 1, 'ocean-custom')`,
      [hrOperator.appUserId],
    ],
  ]) {
    await assert.rejects(
      db.query(sql, params),
      (err) => err.code === "42501" && err.message.includes("APPEARANCE_FORBIDDEN"),
    );
  }

  // 3. Register skin_raster and logo assets
  const rasterId = nextUuid();
  const rasterSha = sha256Hex("raster-bytes");
  await db.query(
    `select public.org_branding_register_asset_v1($1::uuid, $2::uuid, 'skin_raster', $3, 'image/webp', 2048, 1280, 720, $4)`,
    [fullAdmin.appUserId, rasterId, `preview/org-branding/skin_raster/${rasterId}.webp`, rasterSha],
  );

  const logoId = nextUuid();
  await db.query(
    `select public.org_branding_register_asset_v1($1::uuid, $2::uuid, 'logo', $3, 'image/png', 1024, 200, 50, $4)`,
    [fullAdmin.appUserId, logoId, `preview/org-branding/logo/${logoId}.png`, sha256Hex("logo")],
  );

  // 4. Install validations: built-in rejected, wrong kind asset rejected, missing asset rejected
  await assert.rejects(
    db.query(
      `select public.org_skin_package_install_v1($1::uuid, 'hr-partner', 1, 'BuiltIn', $2::text[], $3::jsonb, null)`,
      [fullAdmin.appUserId, ["topnav"], JSON.stringify(sampleManifest("hr-partner"))],
    ),
    (err) => err.message.includes("SKIN_PACKAGE_BUILTIN_ID_FORBIDDEN"),
  );
  await assert.rejects(
    db.query(
      `select public.org_skin_package_install_v1($1::uuid, 'bad-kind', 1, 'Bad Kind', $2::text[], $3::jsonb, $4::uuid)`,
      [fullAdmin.appUserId, ["topnav"], JSON.stringify(sampleManifest("bad-kind")), logoId],
    ),
    (err) => err.message.includes("BRANDING_ASSET_INVALID"),
  );
  await assert.rejects(
    db.query(
      `select public.org_skin_package_install_v1($1::uuid, 'missing-asset', 1, 'Missing', $2::text[], $3::jsonb, $4::uuid)`,
      [fullAdmin.appUserId, ["topnav"], JSON.stringify(sampleManifest("missing-asset")), nextUuid()],
    ),
    (err) => err.code === "P0002" && err.message.includes("BRANDING_ASSET_NOT_FOUND"),
  );

  // 5. Install sidebar-only skin with raster -> starts disabled, visible in admin, hidden in public
  const sidebarManifest = sampleManifest("sidebar-ocean", ["sidebar"]);
  const { rows: installedRows } = await db.query(
    `select public.org_skin_package_install_v1($1::uuid, 'sidebar-ocean', 1, 'Sidebar Ocean', $2::text[], $3::jsonb, $4::uuid) as payload`,
    [fullAdmin.appUserId, ["sidebar"], JSON.stringify(sidebarManifest), rasterId],
  );
  const installed = installedRows[0].payload;
  assert.equal(installed.skins.length, 1);
  assert.equal(installed.skins[0].enabled, false);
  assert.equal(installed.skins[0].background_sha256, rasterSha);

  // Duplicate ID conflict -> 23505 SKIN_PACKAGE_ID_CONFLICT
  await assert.rejects(
    db.query(
      `select public.org_skin_package_install_v1($1::uuid, 'sidebar-ocean', 1, 'Dup', $2::text[], $3::jsonb, null)`,
      [fullAdmin.appUserId, ["sidebar"], JSON.stringify(sidebarManifest)],
    ),
    (err) => err.code === "23505" && err.message.includes("SKIN_PACKAGE_ID_CONFLICT"),
  );

  // Public payload & public asset RPC still hide disabled skin & its raster
  const { rows: pubBefore } = await db.query(
    `select public.org_appearance_get_public_v1() as payload`,
  );
  assert.deepEqual(pubBefore[0].payload.skins, []);
  const { rows: assetBefore } = await db.query(
    `select public.org_branding_get_asset_v1($1::uuid) as asset`,
    [rasterId],
  );
  assert.equal(assetBefore[0].asset, null);

  // 6. Save theme v2 with incompatible layout ('topnav' + 'sidebar-ocean') -> SKIN_LAYOUT_INCOMPATIBLE
  await assert.rejects(
    db.query(
      `select public.org_theme_layout_settings_save_v2($1::uuid, 1, 'topnav', 'sidebar-ocean', $2::text[], true)`,
      [fullAdmin.appUserId, ["sidebar-ocean", "hr-partner"]],
    ),
    (err) => err.code === "22023" && err.message.includes("SKIN_LAYOUT_INCOMPATIBLE"),
  );

  // 7. Save theme v2 with layout='sidebar' & default='sidebar-ocean' -> succeeds, enables skin & raster, leaves branding v1
  const { rows: savedRows } = await db.query(
    `select public.org_theme_layout_settings_save_v2($1::uuid, 1, 'sidebar', 'sidebar-ocean', $2::text[], false) as payload`,
    [fullAdmin.appUserId, ["sidebar-ocean", "hr-partner"]],
  );
  const saved = savedRows[0].payload;
  assert.equal(saved.theme.layout_id, "sidebar");
  assert.equal(saved.theme.default_theme_id, "sidebar-ocean");
  assert.equal(saved.theme.version, 2);
  assert.equal(saved.branding.version, 1);
  assert.equal(saved.skins[0].enabled, true);

  const { rows: pubAfter } = await db.query(
    `select public.org_appearance_get_public_v1() as payload`,
  );
  assert.equal(pubAfter[0].payload.theme.layout_id, "sidebar");
  assert.equal(pubAfter[0].payload.skins.length, 1);
  assert.equal(pubAfter[0].payload.skins[0].background_sha256, rasterSha);

  const { rows: assetAfter } = await db.query(
    `select public.org_branding_get_asset_v1($1::uuid) as asset`,
    [rasterId],
  );
  assert.equal(assetAfter[0].asset.sha256, rasterSha);

  // 8. Cannot delete active default skin -> SKIN_PACKAGE_IN_USE
  await assert.rejects(
    db.query(
      `select public.org_skin_package_delete_v1($1::uuid, 2, 'sidebar-ocean')`,
      [fullAdmin.appUserId],
    ),
    (err) => err.message.includes("SKIN_PACKAGE_IN_USE"),
  );

  // 9. Switch default back to hr-partner (keep sidebar-ocean enabled) -> v3, then delete sidebar-ocean -> v4
  await db.query(
    `select public.org_theme_layout_settings_save_v2($1::uuid, 2, 'sidebar', 'hr-partner', $2::text[], true)`,
    [fullAdmin.appUserId, ["hr-partner", "sidebar-ocean"]],
  );

  // Stale version on delete -> PT409
  await assert.rejects(
    db.query(
      `select public.org_skin_package_delete_v1($1::uuid, 2, 'sidebar-ocean')`,
      [fullAdmin.appUserId],
    ),
    (err) => err.code === "PT409" && err.message.includes("ORG_THEME_VERSION_CONFLICT:3"),
  );

  const { rows: deletedRows } = await db.query(
    `select public.org_skin_package_delete_v1($1::uuid, 3, 'sidebar-ocean') as payload`,
    [fullAdmin.appUserId],
  );
  const deleted = deletedRows[0].payload;
  assert.equal(deleted.theme.version, 4);
  assert.deepEqual(deleted.theme.enabled_theme_ids, ["hr-partner"]);
  assert.deepEqual(deleted.skins, []);

  // Raster asset is hidden publicly again after delete
  const { rows: assetDeleted } = await db.query(
    `select public.org_branding_get_asset_v1($1::uuid) as asset`,
    [rasterId],
  );
  assert.equal(assetDeleted[0].asset, null);

  // Deleting again -> SKIN_PACKAGE_NOT_FOUND
  await assert.rejects(
    db.query(
      `select public.org_skin_package_delete_v1($1::uuid, 4, 'sidebar-ocean')`,
      [fullAdmin.appUserId],
    ),
    (err) => err.code === "P0002" && err.message.includes("SKIN_PACKAGE_NOT_FOUND"),
  );
});
