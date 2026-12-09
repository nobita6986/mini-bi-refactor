/**
 * PGlite database acceptance & security test suite for:
 *   `supabase/migrations/20261208120000_org_maintenance_mode.sql`
 */
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { PGlite } from "@electric-sql/pglite";

const MIGRATION_DIR = path.resolve("supabase/migrations");
const TARGET_MIGRATION = "20261208120000_org_maintenance_mode.sql";

const TABLES = ["org_maintenance_settings"];

const SERVICE_RPCS = [
  "public.org_maintenance_get_public_v1()",
  "public.org_maintenance_admin_get_v1(uuid)",
  "public.org_maintenance_update_v1(uuid,integer,boolean,text,boolean,text)",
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
  return `88000000-0000-4000-8000-${hex}`;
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
       values ($1::uuid, $2::uuid, 'org-maintenance test seed')`,
      [rows[0].group_id, appUserId],
    );
  }
  return { authSubject, appUserId, displayName };
}

test("org maintenance migration enforces FORCE RLS, table ACLs, RPC ACLs, and atomic rollback", async () => {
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
  const names = (await readdir(MIGRATION_DIR))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const name of names) {
    if (name === TARGET_MIGRATION) break;
    await rollbackDb.exec(await readFile(path.join(MIGRATION_DIR, name), "utf8"));
  }
  const targetSql = await readFile(path.join(MIGRATION_DIR, TARGET_MIGRATION), "utf8");
  await rollbackDb.exec("begin");
  await rollbackDb.exec(stripOuterTransaction(targetSql));
  await rollbackDb.exec("rollback");

  const { rows: afterRollback } = await rollbackDb.query(
    `select to_regclass('public.org_maintenance_settings') as tbl`,
  );
  assert.equal(afterRollback[0].tbl, null);
});

test("org maintenance RPCs enforce Full Admin authorization, singleton constraints, and PT409 optimistic lock", async () => {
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

  // 1. Public read returns seeded defaults
  const { rows: [pubInit] } = await db.query(
    `select public.org_maintenance_get_public_v1() as res`,
  );
  assert.equal(pubInit.res.bi_enabled, false);
  assert.equal(pubInit.res.portal_enabled, false);
  assert.equal(pubInit.res.bi_message, "Hệ thống đang bảo trì. Vui lòng quay lại sau.");
  assert.equal(pubInit.res.portal_message, "Hệ thống đang bảo trì. Vui lòng quay lại sau.");
  assert.equal(pubInit.res.version, 1);
  assert.ok(typeof pubInit.res.updated_at === "string" && pubInit.res.updated_at.length > 0);

  // 2. Non-admin / disabled / null fail closed
  for (const badId of [hrOperator.appUserId, disabledAdmin.appUserId, nextUuid(), null]) {
    await assert.rejects(
      () => db.query(`select public.org_maintenance_admin_get_v1($1::uuid)`, [badId]),
      (err) => err.message.includes("APPEARANCE_FORBIDDEN") || err.code === "42501",
    );
    await assert.rejects(
      () =>
        db.query(
          `select public.org_maintenance_update_v1($1::uuid, 1, true, 'x', false, 'y')`,
          [badId],
        ),
      (err) => err.message.includes("APPEARANCE_FORBIDDEN") || err.code === "42501",
    );
  }

  // 3. Full Admin read & update
  const { rows: [adminInit] } = await db.query(
    `select public.org_maintenance_admin_get_v1($1::uuid) as res`,
    [fullAdmin.appUserId],
  );
  assert.equal(adminInit.res.version, 1);
  assert.equal(adminInit.res.updated_by, null);

  const { rows: [updated] } = await db.query(
    `select public.org_maintenance_update_v1($1::uuid, $2, $3, $4, $5, $6) as res`,
    [
      fullAdmin.appUserId,
      1,
      true,
      "  Web BI đang nâng cấp định kỳ.  ",
      true,
      "Cổng Việc làm bảo trì 15 phút.",
    ],
  );
  assert.equal(updated.res.bi_enabled, true);
  assert.equal(updated.res.bi_message, "Web BI đang nâng cấp định kỳ.");
  assert.equal(updated.res.portal_enabled, true);
  assert.equal(updated.res.portal_message, "Cổng Việc làm bảo trì 15 phút.");
  assert.equal(updated.res.version, 2);
  assert.equal(updated.res.updated_by, fullAdmin.appUserId);
  assert.equal(updated.res.updated_by_name, "System Owner");

  // 4. Stale version triggers PT409 + ORG_MAINTENANCE_VERSION_CONFLICT:2
  await assert.rejects(
    () =>
      db.query(
        `select public.org_maintenance_update_v1($1::uuid, 1, false, 'A', false, 'B')`,
        [fullAdmin.appUserId],
      ),
    (err) =>
      err.code === "PT409" &&
      err.message.includes("ORG_MAINTENANCE_VERSION_CONFLICT:2"),
  );

  // 5. Validation guards & singleton constraints
  await assert.rejects(
    () =>
      db.query(
        `select public.org_maintenance_update_v1($1::uuid, 2, false, '   ', false, 'B')`,
        [fullAdmin.appUserId],
      ),
    (err) => err.message.includes("ORG_MAINTENANCE_VALIDATION_ERROR"),
  );
  await assert.rejects(
    () =>
      db.query(
        `select public.org_maintenance_update_v1($1::uuid, 2, false, $2, false, 'B')`,
        [fullAdmin.appUserId, "a".repeat(501)],
      ),
    (err) => err.message.includes("ORG_MAINTENANCE_VALIDATION_ERROR"),
  );
  await assert.rejects(
    () => db.query(`insert into public.org_maintenance_settings (id) values (2)`),
    (err) => err.code === "23514",
  );
});
