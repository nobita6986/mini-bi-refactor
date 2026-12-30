/**
 * Migration 20261230213000: Vietnamese case- and diacritic-insensitive search
 * across all active BI search RPCs under PostgreSQL `locale=C` (matching Prod).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const UPGRADED_RPCS = [
  "asset_list_active_holdings_v1",
  "asset_list_v1",
  "attendance_admin_report",
  "attendance_monthly_matrix_report",
  "branch_list_v1",
  "direct_entry_export_workers",
  "direct_entry_list_app_users_admin",
  "direct_entry_list_collaborators_admin",
  "direct_entry_list_intake_batches",
  "direct_entry_list_labor_types_admin",
  "direct_entry_list_missing_document_workers",
  "direct_entry_list_personnel_filtered_admin",
  "direct_entry_list_project_manager_candidates",
  "direct_entry_list_project_team_scopes_admin",
  "direct_entry_list_team_leader_candidates",
  "direct_entry_list_team_leader_history",
  "direct_entry_list_team_leaders_current",
  "direct_entry_list_team_leaders_scheduled",
  "direct_entry_list_team_leaders_suspended",
  "direct_entry_list_team_membership_current",
  "direct_entry_list_team_membership_history",
  "direct_entry_list_team_membership_scheduled",
  "direct_entry_list_teams_admin",
  "direct_entry_list_vendors_admin",
  "hr_bulletin_list_archive",
  "leave_management__internal_normalize_search",
  "leave_management_get_admin_overview",
  "leave_management_monthly_report",
  "org_department_list_accounting_candidates_admin",
  "org_department_list_accounting_memberships_admin",
  "org_department_list_person_memberships_admin",
  "org_department_list_persons_admin",
  "org_department_list_recruitment_teams_admin",
  "org_department_list_user_directory_admin",
  "partner_vendor_list_workers",
  "salary_advance_list_disbursement_batches",
  "vendor_finance_list_project_accountants_admin",
  "vendor_finance_list_vendors",
  "workday_payroll_list_rows_v1",
  "workday_payroll_search_workers_v1",
  "worker_edit_history_search",
  "worker_identity_list_workers_filtered",
  "worker_portal_bi_list_complaints_v2",
  "worker_portal_bi_list_referrals_v1",
];

function binary(name) {
  const binDir =
    process.env.P3_1_W02A_PG_BIN ??
    (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  const candidate = binDir
    ? path.join(binDir, `${name}${process.platform === "win32" ? ".exe" : ""}`)
    : name;
  const result = spawnSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true });
  return result.error ? null : candidate;
}

function runBin(file, args, { ignoreOutput = false } = {}) {
  const result = spawnSync(file, args, {
    encoding: "utf8",
    windowsHide: true,
    ...(ignoreOutput ? { stdio: "ignore" } : {}),
  });
  assert.equal(result.status, 0, `${path.basename(file)} failed:\n${result.stderr || result.stdout}`);
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  return port;
}

describe("Vietnamese case- and diacritic-insensitive search (Real PG18 locale=C)", () => {
  const initdb = binary("initdb");
  const pgCtl = binary("pg_ctl");
  let tempDir;
  let dataDir;
  let port;
  let db;

  before(async () => {
    assert.ok(initdb && pgCtl, "PostgreSQL binaries (initdb/pg_ctl) are required");
    tempDir = await mkdtemp(path.join(os.tmpdir(), "vn-search-pg-"));
    dataDir = path.join(tempDir, "data");
    port = await freePort();
    runBin(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"], {
      ignoreOutput: true,
    });
    runBin(
      pgCtl,
      ["-D", dataDir, "-l", path.join(tempDir, "pg.log"), "-o", `-p ${port} -k ${tempDir}`, "start"],
      { ignoreOutput: true },
    );

    db = new Client({
      host: "127.0.0.1",
      port,
      user: "postgres",
      database: "postgres",
      application_name: "vn_search_fold_test",
    });
    await db.connect();

    // Minimal Supabase auth/role shim
    await db.query(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
      end $$;
      create schema if not exists auth;
      create table if not exists auth.users (
        id uuid primary key,
        email text,
        raw_user_meta_data jsonb default '{}'::jsonb,
        created_at timestamptz default now()
      );
      create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create or replace function auth.role() returns text language sql stable as $$ select 'service_role'::text $$;
    `);

    const dbUrl = `postgresql://postgres@127.0.0.1:${port}/postgres`;
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "vnfold" }),
      createClient: (u) => new Client({ connectionString: u }),
      log() {},
    });
  });

  after(async () => {
    try {
      await db?.end();
    } finally {
      if (dataDir && pgCtl) {
        spawnSync(pgCtl, ["-D", dataDir, "stop", "-m", "immediate"], { stdio: "ignore", windowsHide: true });
      }
      if (tempDir) {
        await rm(tempDir, { recursive: true, force: true });
      }
    }
  });

  it("folds Vietnamese uppercase/lowercase diacritics and đ/Đ identically under locale=C", async () => {
    const loc = await db.query("select datcollate, datctype from pg_database where datname = 'postgres'");
    assert.equal(loc.rows[0].datcollate, "C");

    const samples = [
      "Tú",
      "TÚ",
      "tú",
      "tu",
      "TU",
      "Nguyễn ĐỨC TÚ",
      "NGUYỄN ĐỨC TÚ",
      "nguyễn đức tú",
      "nguyen duc tu",
    ];
    for (const s of samples) {
      const r = await db.query(
        "select public.worker_identity_fold_vietnamese($1) as f1, public.leave_management__internal_normalize_search($1) as f2",
        [s],
      );
      const expected = s.length <= 2 ? "tu" : "nguyen duc tu";
      assert.equal(r.rows[0].f1, expected, `worker_identity_fold_vietnamese(${s})`);
      assert.equal(r.rows[0].f2, expected, `leave_management__internal_normalize_search(${s})`);
    }
  });

  it("upgrades all 44 target search functions with zero leftover ILIKE and strict service_role ACL", async () => {
    const res = await db.query(
      `
      select p.proname,
             pg_get_function_identity_arguments(p.oid) as args,
             p.prosrc,
             has_function_privilege('anon', p.oid, 'EXECUTE') as anon_e,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_e,
             has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_e
        from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public'
         and p.proname = any($1::text[])
         and p.prosrc ~* 'worker_identity_fold_vietnamese'
      `,
      [UPGRADED_RPCS],
    );
    const coveredNames = new Set(res.rows.map((r) => r.proname));
    for (const name of UPGRADED_RPCS) {
      assert.ok(coveredNames.has(name), `RPC ${name} must call public.worker_identity_fold_vietnamese`);
    }
    for (const row of res.rows) {
      assert.equal(row.prosrc.match(/\bilike\b/i), null, `RPC ${row.proname}(${row.args}) must not keep raw ILIKE`);
      assert.equal(row.anon_e, false, `${row.proname} must deny anon EXECUTE`);
      assert.equal(row.auth_e, false, `${row.proname} must deny authenticated EXECUTE`);
      const expectServiceRole = row.proname !== "leave_management__internal_normalize_search";
      assert.equal(row.svc_e, expectServiceRole, `${row.proname} service_role EXECUTE mismatch`);
    }
  });

  it("matches NGUYỄN ĐỨC TÚ when searching Tú, TÚ, tu, ĐỨC, đức, duc across core BI RPCs", async () => {
    const ownerAuth = "99990000-0000-4000-8000-000000000001";
    const ownerApp = "99990000-0000-4000-8000-000000000002";
    const recId = "99990000-0000-4000-8000-000000000003";
    const projId = "PRJ-VN-SEARCH-01";
    const workerId = "99990000-0000-4000-8000-000000000004";
    const entryId = "99990000-0000-4000-8000-000000000005";
    const vendorId = "VND-VN-01";
    const teamId = "99990000-0000-4000-8000-000000000006";
    const candidateId = "99990000-0000-4000-8000-000000000007";
    const submissionId = "99990000-0000-4000-8000-000000000008";

    await db.query("insert into auth.users (id, email) values ($1, 'owner.vn@hrpartner.vn')", [ownerAuth]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1, $2, 'NGUYỄN ĐỨC TÚ', true, true, 1)`,
      [ownerApp, ownerAuth],
    );
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'vn search test admin'
         from public.authz_user_groups where code = 'SYSTEM_ADMIN'`,
      [ownerApp],
    );
    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, lifecycle_status, version)
       values ($1, 'Dự án Bắc Ninh – Quế Võ', true, 'ACTIVE', 1)`,
      [projId],
    );
    await db.query(
      `insert into public.teams (team_id, code, display_name, active)
       values ($1, 'TEAM_BN', 'Đội Tuyển Bắc Ninh', true)`,
      [teamId],
    );
    await db.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, active, version)
       values ($1, 'ĐỖ THỊ ÁNH', 'NS-TU01', true, 1)`,
      [recId],
    );
    await db.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1, 'hrp', '2025-01-01', true)`,
      [recId],
    );
    await db.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1, $2, '2025-01-01', true)`,
      [recId, teamId],
    );
    await db.query(
      `insert into public.vendors (vendor_id, display_name, active, version)
       values ($1, 'Công ty ĐÔNG Ánh', true, 1)`,
      [vendorId],
    );

    const details = {
      display_name: "NGUYỄN ĐỨC TÚ",
      date_of_birth: { state: "provided", value: "1996-06-06" },
      national_id: { state: "provided", value: "001200000099" },
      address: { state: "provided", value: "Bac Ninh" },
      phone: { state: "provided", value: "0988000333" },
    };
    await db.query("begin");
    try {
      await db.query(`insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)`, [candidateId]);
      await db.query(
        `insert into public.worker_profiles (
           worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
           display_name, display_name_norm, profile_candidate_id, version
         ) values ($1::uuid, 'NLD-9900001', 'VERIFIED', '001200000099', 'CCCD_12', 'NGUYỄN ĐỨC TÚ', public.worker_identity_normalize_name('NGUYỄN ĐỨC TÚ'), $2::uuid, 1)`,
        [workerId, candidateId],
      );
      await db.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, version)
         values ($1::uuid, $2::uuid, 'DRAFT', 1)`,
        [submissionId, ownerApp],
      );
      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, labor_type, worker_id, version
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '2026-10-01'::date, 'hrp-2026-990001',
           $6::jsonb, $7::uuid, $8::uuid, 'hrp', 'TEMPORARY', $9::uuid, 1
         )`,
        [entryId, submissionId, candidateId, ownerApp, projId, JSON.stringify(details), recId, teamId, workerId],
      );
      await db.query(
        `update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = version + 1 where submission_id = $1::uuid`,
        [submissionId],
      );
      await db.query("commit");
    } catch (err) {
      await db.query("rollback");
      throw err;
    }

    // Search workers (used by Web + Android + iOS!) across all case/diacritic variants
    for (const q of ["Tú", "TÚ", "tú", "tu", "TU", "ĐỨC", "đức", "duc", "Nguyễn Đức Tú"]) {
      const wr = await db.query(
        `select public.worker_identity_list_workers_filtered(
           $1::uuid, 'all', null::uuid, null::text, null::text, $2::text, 20, current_date,
           null::uuid, null::text, null::text, null::date, null::date, null::text, null::text, false, false
         ) as res`,
        [ownerApp, q],
      );
      const items = wr.rows[0].res?.items ?? [];
      assert.ok(items.some((x) => x.entry_id === entryId), `worker_identity_list_workers_filtered failed for query=${q}`);
    }

    // Search vendors (ĐÔNG Ánh)
    for (const q of ["Đông", "đông", "dong", "ÁNH", "ánh", "anh"]) {
      const vr = await db.query(
        `select public.direct_entry_list_vendors_admin($1::uuid, $2::uuid, $3::text, true, 1, 20) as res`,
        [ownerAuth, ownerApp, q],
      );
      const items = vr.rows[0].res?.vendors ?? [];
      assert.ok(items.some((x) => x.vendor_id === vendorId), `direct_entry_list_vendors_admin failed for query=${q}`);
    }

    // Search teams (Đội Tuyển Bắc Ninh)
    for (const q of ["Đội", "đội", "DOI", "bắc ninh", "BẮC NINH", "bac ninh"]) {
      const tr = await db.query(
        `select public.direct_entry_list_teams_admin($1::uuid, $2::uuid, $3::text, true, 1, 20) as res`,
        [ownerAuth, ownerApp, q],
      );
      const items = tr.rows[0].res?.teams ?? [];
      assert.ok(items.some((x) => x.team_id === teamId), `direct_entry_list_teams_admin failed for query=${q}`);
    }

    // Search personnel (ĐỖ THỊ ÁNH)
    for (const q of ["Đỗ", "đỗ", "DO", "Ánh", "ÁNH", "anh"]) {
      const pr = await db.query(
        `select public.direct_entry_list_personnel_filtered_admin($1::uuid, $2::uuid, $3::text, true, 1, 20, null::uuid) as res`,
        [ownerAuth, ownerApp, q],
      );
      const items = pr.rows[0].res?.personnel ?? [];
      assert.ok(items.some((x) => x.recruiter_id === recId), `direct_entry_list_personnel_filtered_admin failed for query=${q}`);
    }

    // Search app users (NGUYỄN ĐỨC TÚ)
    for (const q of ["Tú", "TÚ", "tu", "ĐỨC", "duc"]) {
      const ur = await db.query(
        `select public.direct_entry_list_app_users_admin($1::uuid, $2::uuid, $3::text, 'all', 1, 20) as res`,
        [ownerAuth, ownerApp, q],
      );
      const items = ur.rows[0].res?.accounts ?? [];
      assert.ok(items.some((x) => (x.app_user_id ?? x.account_ref) === ownerApp), `direct_entry_list_app_users_admin failed for query=${q}`);
    }
  });
});
