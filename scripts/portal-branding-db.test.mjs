/**
 * PGlite database acceptance & security test suite for:
 *   `supabase/migrations/20261204230000_public_jobs_portal_branding.sql`
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const MIGRATION_DIR = path.resolve("supabase/migrations");
const TARGET_MIGRATION = "20261204230000_public_jobs_portal_branding.sql";

const TABLES = [
  "portal_branding_revisions",
  "portal_branding_state",
];

const SERVICE_RPCS = [
  "public.portal_branding_get_public_v1()",
  "public.portal_branding_admin_get_v1(uuid)",
  "public.portal_branding_save_revision_v1(uuid,integer,text,text,text,uuid)",
  "public.portal_branding_save_revision_v2(uuid,integer,text,text,text,uuid,text)",
  "public.portal_branding_restore_revision_v1(uuid,integer,uuid)",
  "public.portal_branding_delete_revision_v1(uuid,integer,uuid)",
  "public.org_branding_register_asset_v1(uuid,uuid,text,text,text,integer,integer,integer,text)",
  "public.org_branding_get_asset_v1(uuid)",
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
  return `77000000-0000-4000-8000-${hex}`;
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
       values ($1::uuid, $2::uuid, 'portal-branding test seed')`,
      [rows[0].group_id, appUserId],
    );
  }
  return { authSubject, appUserId, displayName };
}

test("portal branding migration enforces FORCE RLS, table/RPC ACLs, constraints, and atomic rollback", async () => {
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
    assert.equal(rows[0].svc_exec, true, `${sig} executable by service_role`);
    assert.equal(rows[0].anon_exec, false, `${sig} denied to anon`);
    assert.equal(rows[0].auth_exec, false, `${sig} denied to authenticated`);
    assert.equal(rows[0].pub_exec, false, `${sig} denied to PUBLIC`);
  }

  // Atomic rollback check
  const rollbackDb = new PGlite();
  await rollbackDb.exec(AUTH_PROLOGUE);
  await rollbackDb.exec(
    await readFile(path.join(MIGRATION_DIR, "20261204120000_org_appearance_and_branding.sql"), "utf8"),
  );
  await rollbackDb.exec(
    await readFile(path.join(MIGRATION_DIR, "20261204220000_org_layout_and_skin_packages.sql"), "utf8"),
  );
  const rawSql = await readFile(path.join(MIGRATION_DIR, TARGET_MIGRATION), "utf8");
  await rollbackDb.exec("begin");
  await rollbackDb.exec(stripOuterTransaction(rawSql));
  await rollbackDb.exec("rollback");

  const { rows: afterRollback } = await rollbackDb.query(
    `select to_regclass('public.portal_branding_state') as tbl`,
  );
  assert.equal(afterRollback[0].tbl, null, "rollback leaves zero portal_branding_state table");

  // Re-apply idempotently & check seed + fail-closed admin RPCs
  await rollbackDb.exec(rawSql);
  const { rows: pubRows } = await rollbackDb.query(
    `select public.portal_branding_get_public_v1() as payload`,
  );
  assert.equal(pubRows[0].payload.brand_name, "Việc làm HRPartner");
  assert.equal(pubRows[0].payload.app_title, "Việc làm HRPartner");
  assert.equal(pubRows[0].payload.slogan, "Bản đồ 3D Khu công nghiệp & Nhà máy");
  assert.equal(pubRows[0].payload.logo_asset_id, null);
  assert.equal(pubRows[0].payload.revision_number, 1);
  assert.equal(pubRows[0].payload.version, 1);
  assert.equal(pubRows[0].payload.is_default, true);

  const actorUuid = nextUuid();
  for (const [sql, params] of [
    [`select public.portal_branding_admin_get_v1($1::uuid)`, [actorUuid]],
    [`select public.portal_branding_save_revision_v1($1::uuid, 1, 'A', 'B', 'C', null)`, [actorUuid]],
    [`select public.portal_branding_restore_revision_v1($1::uuid, 1, $2::uuid)`, [actorUuid, nextUuid()]],
  ]) {
    await assert.rejects(
      rollbackDb.query(sql, params),
      (err) => err.code === "42501" && err.message.includes("APPEARANCE_FORBIDDEN"),
      `standalone DB must fail closed on ${sql}`,
    );
  }
});

test("portal branding save/restore, 409 optimistic lock, draft vs published visibility, and BI isolation", async () => {
  const db = await createHeadDatabase();
  const fullAdmin = await seedUser(db, {
    displayName: "System Owner",
    groupCode: "SYSTEM_ADMIN",
  });
  const hrOperator = await seedUser(db, {
    displayName: "HR Operator",
    groupCode: "HR_CATALOG_OPERATOR",
  });

  // Non-Full-Admin denied
  await assert.rejects(
    db.query(`select public.portal_branding_admin_get_v1($1::uuid)`, [hrOperator.appUserId]),
    (err) => err.code === "42501" && err.message.includes("APPEARANCE_FORBIDDEN"),
  );

  // Register a draft portal_logo asset and a BI logo asset
  const portalLogoId = nextUuid();
  const portalLogoSha = sha256Hex("portal-logo-bytes");
  const { rows: regPortal } = await db.query(
    `select public.org_branding_register_asset_v1($1::uuid, $2::uuid, 'portal_logo', $3, 'image/webp', 2048, 240, 60, $4) as asset`,
    [
      fullAdmin.appUserId,
      portalLogoId,
      `branding/preview/portal-logos/${portalLogoId}.webp`,
      portalLogoSha,
    ],
  );
  assert.equal(regPortal[0].asset.kind, "portal_logo");

  // Reject oversized or wrong mime for portal_logo
  await assert.rejects(
    db.query(
      `select public.org_branding_register_asset_v1($1::uuid, $2::uuid, 'portal_logo', 'k', 'image/x-icon', 100, 32, 32, $3)`,
      [fullAdmin.appUserId, nextUuid(), sha256Hex("bad-mime")],
    ),
    (err) => err.code === "22023" && err.message.includes("BRANDING_ASSET_INVALID"),
  );
  await assert.rejects(
    db.query(
      `select public.org_branding_register_asset_v1($1::uuid, $2::uuid, 'portal_logo', 'k', 'image/png', 2097153, 32, 32, $3)`,
      [fullAdmin.appUserId, nextUuid(), sha256Hex("too-big")],
    ),
    (err) => err.code === "22023" && err.message.includes("BRANDING_ASSET_TOO_LARGE"),
  );

  // Draft portal_logo MUST NOT be returned by org_branding_get_asset_v1 before publish,
  // while Full Admin CAN read it via org_branding_get_admin_asset_v1
  const { rows: draftPub } = await db.query(
    `select public.org_branding_get_asset_v1($1::uuid) as asset`,
    [portalLogoId],
  );
  assert.equal(draftPub[0].asset, null);

  const { rows: draftAdmin } = await db.query(
    `select public.org_branding_get_admin_asset_v1($1::uuid, $2::uuid) as asset`,
    [fullAdmin.appUserId, portalLogoId],
  );
  assert.equal(draftAdmin[0].asset.asset_id, portalLogoId);

  // Reject BI logo_asset_id when saving portal branding (must be kind = 'portal_logo')
  const biLogoId = nextUuid();
  await db.query(
    `select public.org_branding_register_asset_v1($1::uuid, $2::uuid, 'logo', $3, 'image/png', 1024, 160, 40, $4)`,
    [fullAdmin.appUserId, biLogoId, `preview/org-branding/logo/${biLogoId}.png`, sha256Hex("bi-logo")],
  );
  await assert.rejects(
    db.query(
      `select public.portal_branding_save_revision_v1($1::uuid, 1, 'Cổng A', 'Tiêu đề A', 'Slogan A', $2::uuid)`,
      [fullAdmin.appUserId, biLogoId],
    ),
    (err) => err.code === "22023" && err.message.includes("PORTAL_BRANDING_ASSET_INVALID"),
  );

  // Save Revision #2 with portalLogoId
  const { rows: savedRows } = await db.query(
    `select public.portal_branding_save_revision_v1($1::uuid, 1, 'Việc làm Bắc Ninh', 'Tuyển dụng KCN Bắc Ninh', 'Kết nối nhà máy uy tín', $2::uuid) as payload`,
    [fullAdmin.appUserId, portalLogoId],
  );
  const saved = savedRows[0].payload;
  assert.equal(saved.active.brand_name, "Việc làm Bắc Ninh");
  assert.equal(saved.active.app_title, "Tuyển dụng KCN Bắc Ninh");
  assert.equal(saved.active.slogan, "Kết nối nhà máy uy tín");
  assert.equal(saved.active.logo_asset_id, portalLogoId);
  assert.equal(saved.active.logo_sha256, portalLogoSha);
  assert.equal(saved.active.revision_number, 2);
  assert.equal(saved.active.version, 2);
  assert.equal(saved.active.is_default, false);
  assert.equal(saved.revisions.length, 2);
  assert.equal(saved.revisions[0].created_by_name, "System Owner");
  assert.equal(saved.revisions[0].is_active, true);
  assert.equal(saved.revisions[1].is_default, true);

  // Now org_branding_get_asset_v1 MUST return the published portal_logo
  const { rows: pubVis } = await db.query(
    `select public.org_branding_get_asset_v1($1::uuid) as asset`,
    [portalLogoId],
  );
  assert.equal(pubVis[0].asset.asset_id, portalLogoId);

  // BI appearance tables MUST remain untouched!
  const { rows: biPub } = await db.query(
    `select public.org_appearance_get_public_v1() as payload`,
  );
  assert.equal(biPub[0].payload.branding.brand_name, "HRPartner");
  assert.equal(biPub[0].payload.branding.app_title, "Hệ thống báo cáo HRP");
  assert.equal(biPub[0].payload.branding.version, 1);
  assert.equal(biPub[0].payload.branding.revision_number, 1);

  // Optimistic lock mismatch -> PT409 with PORTAL_BRANDING_VERSION_CONFLICT:2
  await assert.rejects(
    db.query(
      `select public.portal_branding_save_revision_v1($1::uuid, 1, 'Stale', 'Stale', 'Stale', null)`,
      [fullAdmin.appUserId],
    ),
    (err) =>
      err.code === "PT409" &&
      err.message.includes("PORTAL_BRANDING_VERSION_CONFLICT:2"),
  );

  // Restore Revision #1 (default_revision_id)
  const { rows: restoredRows } = await db.query(
    `select public.portal_branding_restore_revision_v1($1::uuid, 2, $2::uuid) as payload`,
    [fullAdmin.appUserId, saved.default_revision_id],
  );
  const restored = restoredRows[0].payload;
  assert.equal(restored.active.brand_name, "Việc làm HRPartner");
  assert.equal(restored.active.app_title, "Việc làm HRPartner");
  assert.equal(restored.active.slogan, "Bản đồ 3D Khu công nghiệp & Nhà máy");
  assert.equal(restored.active.logo_asset_id, null);
  assert.equal(restored.active.revision_number, 3);
  assert.equal(restored.active.version, 3);
  assert.equal(restored.active.is_default, true);
  assert.equal(restored.revisions[0].source_revision_id, saved.default_revision_id);

  // Old portalLogoId is no longer active -> org_branding_get_asset_v1 returns NULL again
  const { rows: unpublishedAgain } = await db.query(
    `select public.org_branding_get_asset_v1($1::uuid) as asset`,
    [portalLogoId],
  );
  assert.equal(unpublishedAgain[0].asset, null);

  // Stale restore -> PT409
  await assert.rejects(
    db.query(
      `select public.portal_branding_restore_revision_v1($1::uuid, 2, $2::uuid)`,
      [fullAdmin.appUserId, saved.default_revision_id],
    ),
    (err) =>
      err.code === "PT409" &&
      err.message.includes("PORTAL_BRANDING_VERSION_CONFLICT:3"),
  );

  // support_hotline: default, v2 set, v1 preserve, restore, validation, and empty clear.
  assert.equal(restored.active.support_hotline, "0366 060 116");
  const { rows: [hlSaved] } = await db.query(
    `select public.portal_branding_save_revision_v2($1::uuid, 3, 'Acme Jobs', 'Acme Jobs', 'Slogan', null, '1900 8888') as payload`,
    [fullAdmin.appUserId],
  );
  assert.equal(hlSaved.payload.active.support_hotline, "1900 8888");
  const hlRevId = hlSaved.payload.active.revision_id;

  const { rows: [v1Preserved] } = await db.query(
    `select public.portal_branding_save_revision_v1($1::uuid, 4, 'Acme Jobs 2', 'Acme Jobs 2', 'Slogan 2', null) as payload`,
    [fullAdmin.appUserId],
  );
  assert.equal(v1Preserved.payload.active.support_hotline, "1900 8888");

  const { rows: [hlCleared] } = await db.query(
    `select public.portal_branding_save_revision_v2($1::uuid, 5, 'Acme Jobs 3', 'Acme Jobs 3', 'Slogan 3', null, '') as payload`,
    [fullAdmin.appUserId],
  );
  assert.equal(hlCleared.payload.active.support_hotline, "");

  const { rows: [hlRestored] } = await db.query(
    `select public.portal_branding_restore_revision_v1($1::uuid, 6, $2::uuid) as payload`,
    [fullAdmin.appUserId, hlRevId],
  );
  assert.equal(hlRestored.payload.active.support_hotline, "1900 8888");

  for (const badHotline of ["1".repeat(33), "1900\u0007"]) {
    await assert.rejects(
      db.query(
        `select public.portal_branding_save_revision_v2($1::uuid, 7, 'A', 'A', 'A', null, $2)`,
        [fullAdmin.appUserId, badHotline],
      ),
      (err) => err.code === "22023" && err.message.includes("PORTAL_BRANDING_VALIDATION_ERROR"),
    );
  }

  // Hotline-only change or clear to "" must mark is_default = false; default hotline restores is_default = true.
  const { rows: [hlOnly] } = await db.query(
    `select public.portal_branding_save_revision_v2($1::uuid, 7, 'Việc làm HRPartner', 'Việc làm HRPartner', 'Bản đồ 3D Khu công nghiệp & Nhà máy', null, '1900 7777') as payload`,
    [fullAdmin.appUserId],
  );
  assert.equal(hlOnly.payload.active.is_default, false);
  assert.equal(hlOnly.payload.revisions[0].is_default, false);

  const { rows: [hlOnlyCleared] } = await db.query(
    `select public.portal_branding_save_revision_v2($1::uuid, 8, 'Việc làm HRPartner', 'Việc làm HRPartner', 'Bản đồ 3D Khu công nghiệp & Nhà máy', null, '') as payload`,
    [fullAdmin.appUserId],
  );
  assert.equal(hlOnlyCleared.payload.active.is_default, false);
  assert.equal(hlOnlyCleared.payload.revisions[0].is_default, false);

  const { rows: [hlOnlyDefault] } = await db.query(
    `select public.portal_branding_save_revision_v2($1::uuid, 9, 'Việc làm HRPartner', 'Việc làm HRPartner', 'Bản đồ 3D Khu công nghiệp & Nhà máy', null, '0366 060 116') as payload`,
    [fullAdmin.appUserId],
  );
  assert.equal(hlOnlyDefault.payload.active.is_default, true);
  assert.equal(hlOnlyDefault.payload.revisions[0].is_default, true);

  const { rows: [paged] } = await db.query(
    `select public.branding_revisions_before_v1($1::uuid, 'portal', $2::integer) as payload`,
    [fullAdmin.appUserId, hlOnlyDefault.payload.active.revision_number],
  );
  assert.equal(paged.payload.revisions[0].is_default, false);
  assert.equal(paged.payload.revisions[1].is_default, false);
});
