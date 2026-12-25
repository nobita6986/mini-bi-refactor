import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { AUTH_PROLOGUE } from "./lib/s04c-read-fixture.mjs";

const MIGRATION_NAME = "20261028100000_hf_postgrest_conflict_sqlstate_pt409.sql";
const FINAL_CUTOVER_MIGRATION_NAME =
  "20261225173000_hf_eliminate_postgrest_40001_infinite_retry_pt409.sql";
const MIGRATION_DIR = path.resolve("supabase/migrations");
const APP_CONFLICT = "errcode[[:space:]]*=[[:space:]]*'40001'";

const FULL_CHAIN_PREAMBLE = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema if not exists auth;
  create table if not exists auth.users (
    id uuid primary key,
    email text,
    raw_user_meta_data jsonb not null default '{}'::jsonb
  );
  create table if not exists auth.sessions (
    id uuid primary key,
    user_id uuid not null,
    created_at timestamptz not null default now(),
    not_after timestamptz
  );
  create table if not exists public.schema_migrations (
    version text primary key,
    checksum text not null,
    applied_at timestamptz not null default now()
  );
`;

test("PT409 migration rewrites app conflicts without changing function security metadata", async () => {
  const db = new PGlite();
  try {
    await db.exec(AUTH_PROLOGUE);
    const names = (await readdir(MIGRATION_DIR)).filter((name) => name.endsWith(".sql")).sort();
    const migrationIndex = names.indexOf(MIGRATION_NAME);
    assert.notEqual(migrationIndex, -1, "forward migration exists");

    for (const name of names.slice(0, migrationIndex)) {
      await db.exec(await readFile(path.join(MIGRATION_DIR, name), "utf8"));
    }

    const { rows: before } = await db.query(
      `select p.oid, p.proowner, p.proacl, p.prosecdef, p.proconfig
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
         join pg_catalog.pg_language l on l.oid = p.prolang
        where n.nspname = 'public' and l.lanname = 'plpgsql'
          and p.prosrc ~* $1
        order by p.oid`,
      [APP_CONFLICT],
    );
    assert.ok(before.length >= 50, `expected broad active coverage, found ${before.length} functions`);

    await db.exec(`
      create function public.postgrest_conflict_sqlstate_test_probe()
      returns void language plpgsql as $$
      begin
        raise exception using errcode = '40001', message = 'test version conflict';
      end
      $$;
      grant execute on function public.postgrest_conflict_sqlstate_test_probe() to service_role;
    `);
    const { rows: probeBefore } = await db.query(
      `select oid, proowner, proacl, prosecdef, proconfig
         from pg_catalog.pg_proc
        where oid = 'public.postgrest_conflict_sqlstate_test_probe()'::regprocedure`,
    );
    await db.query(`
      create temporary table conflict_function_snapshot (
        oid oid primary key,
        proowner oid,
        proacl aclitem[],
        prosecdef boolean,
        proconfig text[]
      )
    `);
    await db.query(
      `insert into conflict_function_snapshot (oid, proowner, proacl, prosecdef, proconfig)
       select oid, proowner, proacl, prosecdef, proconfig from unnest($1::oid[]) as f(oid)
       join pg_catalog.pg_proc p using (oid)`,
      [before.map((row) => row.oid)],
    );
    await db.query(
      `insert into conflict_function_snapshot (oid, proowner, proacl, prosecdef, proconfig)
       values ($1, $2, $3, $4, $5)`,
      [probeBefore[0].oid, probeBefore[0].proowner, probeBefore[0].proacl, probeBefore[0].prosecdef, probeBefore[0].proconfig],
    );

    await db.exec(await readFile(path.join(MIGRATION_DIR, MIGRATION_NAME), "utf8"));

    const { rows: remaining } = await db.query(
      `select count(*)::int as count
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
         join pg_catalog.pg_language l on l.oid = p.prolang
        where n.nspname = 'public' and l.lanname = 'plpgsql' and p.prosrc ~* $1`,
      [APP_CONFLICT],
    );
    assert.equal(remaining[0].count, 0, "no public function retains app-raised 40001");

    const { rows: metadata } = await db.query(`
      select count(*)::int as total,
             count(*) filter (where p.oid is null)::int as missing,
             count(*) filter (where p.prosrc !~* 'errcode[[:space:]]*=[[:space:]]*''PT409''')::int as not_rewritten,
             count(*) filter (where p.proowner is distinct from s.proowner
               or p.proacl is distinct from s.proacl
               or p.prosecdef is distinct from s.prosecdef
               or p.proconfig is distinct from s.proconfig)::int as security_metadata_changed
        from conflict_function_snapshot s
        left join pg_catalog.pg_proc p on p.oid = s.oid
    `);
    assert.equal(metadata[0].total, before.length + 1);
    assert.equal(metadata[0].missing, 0);
    assert.equal(metadata[0].not_rewritten, 0);
    assert.equal(metadata[0].security_metadata_changed, 0);

    await assert.rejects(
      () => db.query("select public.postgrest_conflict_sqlstate_test_probe()"),
      (error) => error.code === "PT409",
    );
  } finally {
    await db.close();
  }
});

test("full migration chain through 20261225173000 eliminates all reintroduced 40001 literals, preserves function security metadata, and raises PT409 on direct_entry_reserve_document_direct_upload version mismatch", async () => {
  const rawBytes = await readFile(path.join(MIGRATION_DIR, FINAL_CUTOVER_MIGRATION_NAME));
  const finalSql = rawBytes.toString("utf8");
  assert.equal(rawBytes.includes(13), false, "final PT409 migration must use strict LF (0 CR bytes)");
  assert.equal(rawBytes.includes(64), false, "final PT409 migration must contain 0 '@' characters");
  assert.equal(/savepoint/i.test(finalSql), false, "final PT409 migration must contain 0 SAVEPOINT literals");

  const db = new PGlite();
  try {
    await db.exec(FULL_CHAIN_PREAMBLE);
    const names = (await readdir(MIGRATION_DIR)).filter((name) => name.endsWith(".sql")).sort();
    const finalIndex = names.indexOf(FINAL_CUTOVER_MIGRATION_NAME);
    assert.notEqual(finalIndex, -1, `${FINAL_CUTOVER_MIGRATION_NAME} exists in supabase/migrations`);

    for (const name of names.slice(0, finalIndex)) {
      await db.exec(await readFile(path.join(MIGRATION_DIR, name), "utf8"));
    }

    const {
      rows: [reserveTarget],
    } = await db.query(
      `select 'public.direct_entry_reserve_document_direct_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text)'::pg_catalog.regprocedure::oid as oid`,
    );
    const { rows: before } = await db.query(
      `select p.oid,
              p.oid::pg_catalog.regprocedure::text as signature,
              p.proowner,
              p.proacl,
              p.prosecdef,
              p.proconfig
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
         join pg_catalog.pg_language l on l.oid = p.prolang
        where n.nspname = 'public'
          and l.lanname = 'plpgsql'
          and p.prosrc ~* $1
        order by p.oid`,
      [APP_CONFLICT],
    );
    console.log(
      `[postgrest-pt409] pre-${FINAL_CUTOVER_MIGRATION_NAME} reintroduced 40001 function count: ${before.length}`,
    );
    console.log(
      `[postgrest-pt409] rewritten functions:\n  - ${before.map((row) => row.signature).join("\n  - ")}`,
    );
    assert.ok(
      before.length >= 30,
      `expected >= 30 reintroduced 40001 functions before cutover, found ${before.length}`,
    );
    const reserveBefore = before.find((row) => row.oid === reserveTarget.oid);
    assert.ok(
      reserveBefore,
      "direct_entry_reserve_document_direct_upload must be among the reintroduced 40001 functions fixed by cutover",
    );

    await db.query(`
      create temporary table full_chain_conflict_snapshot (
        oid oid primary key,
        proowner oid,
        proacl aclitem[],
        prosecdef boolean,
        proconfig text[]
      )
    `);
    for (const row of before) {
      await db.query(
        `insert into full_chain_conflict_snapshot (oid, proowner, proacl, prosecdef, proconfig)
         values ($1, $2, $3, $4, $5)`,
        [row.oid, row.proowner, row.proacl, row.prosecdef, row.proconfig],
      );
    }

    // Apply final cutover migration AND any trailing migrations on main so the full chain stays 40001-free
    for (const name of names.slice(finalIndex)) {
      await db.exec(await readFile(path.join(MIGRATION_DIR, name), "utf8"));
    }

    const { rows: remaining } = await db.query(
      `select p.oid::pg_catalog.regprocedure::text as signature
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
         join pg_catalog.pg_language l on l.oid = p.prolang
        where n.nspname = 'public'
          and l.lanname = 'plpgsql'
          and p.prosrc ~* $1
        order by p.oid`,
      [APP_CONFLICT],
    );
    assert.deepEqual(
      remaining,
      [],
      `0 public PL/pgSQL functions may retain errcode = '40001' after full migration chain`,
    );

    const { rows: metadata } = await db.query(`
      select count(*)::int as total,
             count(*) filter (where p.oid is null)::int as missing,
             count(*) filter (where p.prosrc !~* 'errcode[[:space:]]*=[[:space:]]*''PT409''')::int as not_rewritten,
             count(*) filter (where p.proowner is distinct from s.proowner
               or p.proacl is distinct from s.proacl
               or p.prosecdef is distinct from s.prosecdef
               or p.proconfig is distinct from s.proconfig)::int as security_metadata_changed
        from full_chain_conflict_snapshot s
        left join pg_catalog.pg_proc p on p.oid = s.oid
    `);
    assert.equal(metadata[0].total, before.length);
    assert.equal(metadata[0].missing, 0);
    assert.equal(metadata[0].not_rewritten, 0);
    assert.equal(metadata[0].security_metadata_changed, 0);

    const { rows: reserveAfterRows } = await db.query(
      `select p.proowner, p.proacl, p.prosecdef, p.proconfig
         from pg_catalog.pg_proc p
        where p.oid = $1`,
      [reserveBefore.oid],
    );
    assert.equal(reserveAfterRows.length, 1);
    assert.deepEqual(reserveAfterRows[0], {
      proowner: reserveBefore.proowner,
      proacl: reserveBefore.proacl,
      prosecdef: reserveBefore.prosecdef,
      proconfig: reserveBefore.proconfig,
    });

    // Verify idempotent replay when 0 functions remain
    await db.exec(finalSql);

    // Runtime verification: direct_entry_reserve_document_direct_upload raises PT409 (never 40001) on version mismatch
    const authSub = "99409000-0000-4000-8000-000000000001";
    const appUid = "99409000-0000-4000-8000-000000000002";
    const personId = "99409000-0000-4000-8000-000000000003";
    const candId = "99409000-0000-4000-8000-000000000004";
    const subId = "99409000-0000-4000-8000-000000000005";
    const entryId = "99409000-0000-4000-8000-000000000006";
    const teamId = "99409000-0000-4000-8000-000000000007";
    const recId = "99409000-0000-4000-8000-000000000008";

    await db.exec(`
      insert into auth.users (id, email) values ('${authSub}', 'pt409.admin@hrpartner.local');
      insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
        values ('${appUid}', '${authSub}', 'PT409 Admin', true, true, 1);
      insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
        values ('${personId}', 'HRP-PT409', 'PT409 Admin', '2025-01-01', 'ACTIVE', 1);
      insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
        values ('${appUid}', '${personId}', '2025-01-01T00:00:00Z', 'Seed PT409 test');
      insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, started_at)
        select group_id, '${appUid}'::uuid, 'ADMIN_ASSIGNMENT', 'Seed PT409 admin', '2025-01-01T00:00:00Z'
          from public.authz_user_groups
         where code = 'SYSTEM_ADMIN';
      insert into public.direct_entry_projects (project_id, display_name, active)
        values ('pt409_doc_proj', 'PT409 Doc Project', true);
      insert into public.teams (team_id, code, display_name, active)
        values ('${teamId}', 'PT409_TEAM', 'PT409 Team', true);
      insert into public.recruiters (recruiter_id, display_name, active)
        values ('${recId}', 'PT409 Recruiter', true);
      insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from)
        values ('${recId}', 'hrp', '2024-01-01');
      insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
        values ('${recId}', '${teamId}', '2024-01-01', true);
      insert into public.direct_entry_candidates (candidate_id) values ('${candId}');
      insert into public.direct_entry_submissions (submission_id, created_by_user_id, state)
        values ('${subId}', '${appUid}', 'DRAFT');
      insert into public.direct_entries (
        entry_id, submission_id, candidate_id, created_by_user_id, project_id, provider_type,
        recruiter_id, team_id, first_work_date, employee_code, worker_details, labor_type, version
      ) values (
        '${entryId}', '${subId}', '${candId}', '${appUid}', 'pt409_doc_proj', 'hrp',
        '${recId}', '${teamId}', '2026-01-15', 'hrp-2026-994090',
        '{"display_name":"PT409 Worker","date_of_birth":{"state":"unknown"},"national_id":{"state":"unknown"},"address":{"state":"unknown"},"phone":{"state":"unknown"}}'::jsonb,
        'TEMPORARY', 3
      );
    `);

    await db.exec("begin; set local role service_role;");
    try {
      await assert.rejects(
        () =>
          db.query(
            `select public.direct_entry_reserve_document_direct_upload(
               $1::uuid, $2::uuid, $3::uuid, 99, 'CCCD_FRONT', 'pt409-stale-doc-key', 1024, 'image/jpeg', null
             )`,
            [authSub, appUid, entryId],
          ),
        (error) =>
          error.code === "PT409" && /entry version conflict/i.test(String(error.message)),
      );
    } finally {
      await db.exec("rollback;");
    }
  } finally {
    await db.close();
  }
});
