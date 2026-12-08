#!/usr/bin/env node
/**
 * Phase 6.1 Worker Identity — Data Dry-Run, Idempotent Backfill Apply/Re-Run,
 * Full Reconciliation Audit & Safe Rollback Rehearsal CLI / Module.
 *
 * Modes:
 *   1. Ephemeral local PG18 (`LC_COLLATE='C'`, `LC_CTYPE='C'`, full migrations, synthetic UAT-like dataset):
 *      node scripts/worker-identity-phase6-rehearsal.mjs --ephemeral [--json | --markdown] [--out <file>]
 *   2. Operator mode against an isolated UAT/staging PostgreSQL copy (NEVER run on live prod!):
 *      node scripts/worker-identity-phase6-rehearsal.mjs --database-url <url> --confirm-isolated-copy \
 *        [--rehearse-all | --apply | --rollback-run <run_id>] [--config <json-path>] \
 *        [--admin-app-user-id <uuid> [--admin-auth-user-id <uuid>]] \
 *        [--non-admin-app-user-id <uuid> [--non-admin-auth-user-id <uuid>]] \
 *        [--partner-app-user-id <uuid> [--partner-auth-user-id <uuid>] | --skip-partner-check] \
 *        [--periods <YYYY-MM,...> | --auto-periods] [--allow-partial] \
 *        [--run-label <label>] [--json | --markdown] [--out <file>]
 *
 * Security & Privacy:
 *   - Serialized JSON/Markdown reports contain ZERO raw 12-digit CCCDs, 9-digit CMNDs, DOBs, phones, or full names.
 *   - Historical episodes keep `intake_confirmation_status`, `version`, `updated_at`, `employee_code`, and
 *     downstream records 100% untouched; `worker_identity_direct_entry_transfer_trg` is scoped-disabled only
 *     during the `direct_entries.worker_id` link statement inside the atomic transaction and immediately restored.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";
import { buildSslOptions } from "./lib/supabase-tls.mjs";
import { legacyWorkerDateSql, runWorkerIdentityDryRun } from "./worker-identity-phase1-dry-run.mjs";

const MIGRATION_DIR = path.join(process.cwd(), "supabase", "migrations");

const MONITORED_TRIGGERS = Object.freeze([
  { table: "public.direct_entries", name: "direct_entry_version_guard" },
  { table: "public.direct_entries", name: "worker_identity_direct_entry_transfer_trg" },
  { table: "public.worker_profile_revisions", name: "worker_profile_revisions_immutable" },
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PERIOD_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function assertUuid(value, label) {
  if (typeof value !== "string" || !UUID_RE.test(value.trim())) {
    throw new Error(`Invalid UUID for ${label}: ${JSON.stringify(value)}`);
  }
  return value.trim();
}

export function parsePeriodKeys(input) {
  const tokens = Array.isArray(input)
    ? input.map((v) => String(v))
    : typeof input === "string"
      ? input.split(",")
      : [];
  if (tokens.length === 0) {
    throw new Error("Invalid --periods: provide at least one YYYY-MM month key (e.g. 2026-10,2026-11,2026-12).");
  }
  const seen = new Set();
  const keys = [];
  for (const raw of tokens) {
    const key = raw.trim();
    if (!PERIOD_KEY_RE.test(key)) {
      throw new Error(`Invalid period key ${JSON.stringify(raw)}: expected YYYY-MM (e.g. 2026-10).`);
    }
    if (!seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  }
  keys.sort();
  return keys.map((key) => {
    const year = Number(key.slice(0, 4));
    const month = Number(key.slice(5, 7));
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
    return {
      key,
      from: `${key}-01`,
      to: `${key}-${String(lastDay).padStart(2, "0")}`,
    };
  });
}

async function resolveActorRecord(client, roleName, appUserId, explicitAuthUserId) {
  if (!appUserId) {
    if (explicitAuthUserId) {
      throw new Error(`--${roleName}-auth-user-id requires --${roleName}-app-user-id.`);
    }
    return null;
  }
  const app = assertUuid(appUserId, `--${roleName}-app-user-id`);
  const explicitAuth = explicitAuthUserId ? assertUuid(explicitAuthUserId, `--${roleName}-auth-user-id`) : null;
  const { rows: [row] } = await client.query(
    `select app_user_id::text as app_user_id, auth_subject::text as auth_subject
       from public.direct_entry_app_users
      where app_user_id = $1::uuid`,
    [app],
  );
  if (!row) {
    throw new Error(
      `ACTOR_NOT_FOUND: --${roleName}-app-user-id ${app} does not exist in public.direct_entry_app_users.`,
    );
  }
  const auth = explicitAuth ?? row.auth_subject;
  if (!auth) {
    throw new Error(
      `ACTOR_AUTH_MISSING: public.direct_entry_app_users row ${app} has no auth_subject; pass --${roleName}-auth-user-id.`,
    );
  }
  return { app: row.app_user_id, auth };
}

export async function resolveRehearsalActors(client, config = null) {
  if (!config) return null;
  const resolveSlot = async (roleName, existing, appId, authId) => {
    if (existing?.app && existing?.auth) return existing;
    return resolveActorRecord(
      client,
      roleName,
      existing?.app ?? appId ?? null,
      existing?.auth ?? authId ?? null,
    );
  };
  const admin = await resolveSlot("admin", config.admin, config.adminAppUserId, config.adminAuthUserId);
  const viewer = await resolveSlot(
    "non-admin",
    config.viewer ?? config.nonAdmin,
    config.nonAdminAppUserId,
    config.nonAdminAuthUserId,
  );
  const partner = await resolveSlot("partner", config.partner, config.partnerAppUserId, config.partnerAuthUserId);
  if (!admin && !viewer && !partner) return null;
  return { admin, viewer, partner };
}

export async function resolveRehearsalPeriods(client, { periods = null, autoPeriods = false } = {}) {
  if (Array.isArray(periods)) {
    if (periods.length === 0) return [];
    return typeof periods[0] === "string" ? parsePeriodKeys(periods) : periods;
  }
  if (typeof periods === "string") {
    return parsePeriodKeys(periods);
  }
  if (autoPeriods) {
    const { rows } = await client.query(`
      select distinct to_char(first_work_date, 'YYYY-MM') as period_key
        from public.direct_entries
       where first_work_date is not null
       order by period_key asc
    `);
    return rows.length > 0 ? parsePeriodKeys(rows.map((r) => r.period_key)) : [];
  }
  return [];
}

function resolvePgBinary(name) {
  const binDir =
    process.env.P3_1_W02A_PG_BIN ??
    (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  const candidate = binDir
    ? path.join(binDir, `${name}${process.platform === "win32" ? ".exe" : ""}`)
    : name;
  const result = spawnSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true });
  return result.error ? null : candidate;
}

function runPgBin(file, args) {
  const result = spawnSync(file, args, {
    encoding: "utf8",
    windowsHide: true,
    stdio: "ignore",
  });
  if (result.status !== 0) {
    throw new Error(`${path.basename(file)} failed with exit code ${result.status}`);
  }
}

async function allocateFreePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  return port;
}

function resolveSslForUrl(databaseUrl) {
  let host = "";
  try {
    host = new URL(databaseUrl).hostname.toLowerCase();
  } catch {
    host = "";
  }
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") {
    return false;
  }
  return buildSslOptions();
}

function sha256Hex(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex");
}

function extractProvidedField(workerDetails, key) {
  const field = workerDetails?.[key];
  if (!field || field.state !== "provided") return null;
  const val = typeof field.value === "string" ? field.value.trim() : "";
  return val.length > 0 ? val : null;
}

async function callServiceRpc(client, fnName, args = [], casts = []) {
  const placeholders = args
    .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
    .join(", ");
  const sql = `select public.${fnName}(${placeholders}) as data`;
  await client.query("begin; set local statement_timeout = '30s'; set local role service_role");
  try {
    const res = await client.query(sql, args);
    await client.query("commit");
    return res.rows[0]?.data;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

async function tryServiceRpc(client, fnName, args = [], casts = []) {
  try {
    const data = await callServiceRpc(client, fnName, args, casts);
    return { ok: true, data };
  } catch (err) {
    return { ok: false, code: err?.code ?? "ERR", message: err?.message ?? String(err) };
  }
}

/**
 * Boots an isolated ephemeral PG18 cluster (`LC_COLLATE='C'`, `LC_CTYPE='C'`)
 * and applies every SQL migration in `supabase/migrations`.
 */
export async function bootEphemeralPg18Cluster(migrationDir = MIGRATION_DIR) {
  const initdb = resolvePgBinary("initdb");
  const pgCtl = resolvePgBinary("pg_ctl");
  if (!initdb || !pgCtl) {
    throw new Error("PostgreSQL 18 binaries (initdb/pg_ctl) not found.");
  }

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-p6-rehearsal-"));
  const pgData = path.join(tmpDir, "pgdata");
  const pgLog = path.join(tmpDir, "postgres.log");
  const port = await allocateFreePort();
  let started = false;
  let client = null;

  const cleanup = async () => {
    if (client) {
      await client.end().catch(() => {});
      client = null;
    }
    if (started) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: "ignore",
      });
      started = false;
    }
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  };

  try {
    runPgBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"]);
    runPgBin(pgCtl, [
      "-D",
      pgData,
      "-l",
      pgLog,
      "-w",
      "-o",
      `-F -h 127.0.0.1 -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c deadlock_timeout=100ms -c log_min_messages=warning`,
      "start",
    ]);
    started = true;

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    client = new Client({
      connectionString: databaseUrl,
      application_name: "worker_identity_phase6_rehearsal",
      connectionTimeoutMillis: 5000,
    });
    await client.connect();

    await client.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const allMigrations = (await readdir(migrationDir)).filter((f) => f.endsWith(".sql")).sort();
    const applyRes = await runMigrationApply({
      directory: migrationDir,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18p6rehearsal", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    if (applyRes.appliedCount !== allMigrations.length) {
      throw new Error(
        `Migration apply mismatch: applied=${applyRes.appliedCount}, expected=${allMigrations.length}`,
      );
    }

    const { rows: [locale] } = await client.query(
      "select datcollate as collate_val, datctype as ctype_val from pg_catalog.pg_database where datname = current_database()",
    );
    if (locale.collate_val !== "C" || locale.ctype_val !== "C") {
      throw new Error(`Expected LC_COLLATE='C'/LC_CTYPE='C', got ${JSON.stringify(locale)}`);
    }

    return {
      client,
      databaseUrl,
      port,
      tmpDir,
      migrationsCount: allMigrations.length,
      locale: { collate: locale.collate_val, ctype: locale.ctype_val },
      cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}

/**
 * Ensures the idempotent backfill execution audit manifest table exists (FORCE RLS, service_role only).
 */
export async function ensureBackfillRunsTable(client) {
  await client.query(`
    create table if not exists public.worker_identity_backfill_runs (
      run_id uuid primary key default gen_random_uuid(),
      run_label text not null check (pg_catalog.length(pg_catalog.btrim(run_label)) between 1 and 128),
      status text not null check (status in ('RUNNING', 'APPLIED', 'ROLLED_BACK', 'FAILED')),
      actor_user_id uuid null references public.direct_entry_app_users(app_user_id) on delete restrict,
      counter_before bigint not null check (counter_before >= 0),
      counter_after bigint null check (counter_after is null or counter_after >= 0),
      created_worker_ids uuid[] not null default '{}',
      created_alias_codes text[] not null default '{}',
      created_hold_ids uuid[] not null default '{}',
      linked_entry_ids uuid[] not null default '{}',
      dry_run_summary jsonb not null default '{}'::jsonb,
      apply_summary jsonb not null default '{}'::jsonb,
      rollback_summary jsonb null,
      started_at timestamptz not null default now(),
      completed_at timestamptz null,
      rolled_back_at timestamptz null
    );
    alter table public.worker_identity_backfill_runs enable row level security;
    alter table public.worker_identity_backfill_runs force row level security;
    revoke all on table public.worker_identity_backfill_runs from public, anon, authenticated;
    grant select, insert, update on table public.worker_identity_backfill_runs to service_role;
  `);
}

/**
 * Seeds a comprehensive, deterministic pre-backfill UAT-like dataset on ephemeral PG18
 * covering all Phase 6.1 identity, multi-episode, conflict, legacy ID, lifecycle,
 * downstream operational, edit-history, and multi-channel/multi-month reporting cases.
 */
export async function seedPhase6RehearsalFixture(client) {
  // Hex 'b600' prefix in node segment prevents UUIDs from ever resembling 12-digit CCCDs.
  let seq = 1;
  const fxUuid = () => `a6b60000-0000-4000-8000-b600${String(seq++).padStart(8, "0")}`;
  const fxKey = (tag) => `p6_reh_${tag}_${seq++}`;

  const { rows: [dates] } = await client.query(`
    with d as (select public.direct_entry_authorization_date() as today_vn)
    select
      d.today_vn::text as today_vn,
      (d.today_vn + 5)::text as future_5d_vn,
      date_trunc('month', d.today_vn)::date::text as m0_start,
      ((date_trunc('month', d.today_vn) + interval '1 month' - interval '1 day')::date)::text as m0_end,
      to_char(date_trunc('month', d.today_vn)::date, 'YYYY-MM') as m0_key,
      (date_trunc('month', d.today_vn) - interval '1 month')::date::text as m1_start,
      (date_trunc('month', d.today_vn)::date - 1)::text as m1_end,
      to_char((date_trunc('month', d.today_vn) - interval '1 month')::date, 'YYYY-MM') as m1_key,
      (date_trunc('month', d.today_vn) - interval '2 months')::date::text as m2_start,
      ((date_trunc('month', d.today_vn) - interval '1 month')::date - 1)::text as m2_end,
      to_char((date_trunc('month', d.today_vn) - interval '2 months')::date, 'YYYY-MM') as m2_key,
      ((date_trunc('month', d.today_vn) - interval '2 months')::date + 4)::text as m2_d1,
      ((date_trunc('month', d.today_vn) - interval '2 months')::date + 10)::text as m2_d2,
      ((date_trunc('month', d.today_vn) - interval '2 months')::date + 16)::text as m2_d3,
      ((date_trunc('month', d.today_vn) - interval '1 month')::date + 4)::text as m1_d1,
      ((date_trunc('month', d.today_vn) - interval '1 month')::date + 11)::text as m1_d2,
      ((date_trunc('month', d.today_vn) - interval '1 month')::date + 18)::text as m1_d3,
      least(d.today_vn, (date_trunc('month', d.today_vn)::date))::text as m0_d1
    from d
  `);

  const { rows: depts } = await client.query(
    "select department_id::text, system_key from public.organization_departments where is_active = true",
  );
  const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

  const { rows: grps } = await client.query(
    "select group_id::text, code from public.authz_user_groups where active = true",
  );
  const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

  const seedStaff = async ({ slug, displayName, deptKey }) => {
    const auth = fxUuid();
    const app = fxUuid();
    const personId = fxUuid();
    await client.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@p6rehearsal.local`,
    ]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [app, auth, displayName],
    );
    await client.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
       values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
      [personId, `EMP-P6-${slug.toUpperCase()}`, displayName],
    );
    await client.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed P6 rehearsal')`,
      [app, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed P6 rehearsal dept')`,
      [personId, deptByKey[deptKey]],
    );
    return { auth, app, displayName };
  };

  const admin = await seedStaff({ slug: "admin", displayName: "Admin Rehearsal P6", deptKey: "MANAGEMENT_BOD" });
  await client.query(
    `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
     values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed P6 admin', true, 'PROTECTED_OWNER_ADMIN')`,
    [grpByCode.SYSTEM_ADMIN, admin.app],
  );

  // Non-admin recruiter actor for permission-boundary verification
  const viewer = await seedStaff({ slug: "recruiter_ops", displayName: "Recruiter Ops P6", deptKey: "RECRUITMENT" });
  const grpOpsId = fxUuid();
  await client.query(
    `insert into public.authz_user_groups (group_id, code, name, description, department_id, is_system_admin, active, version)
     values ($1::uuid, 'GRP_P6_OPS', 'Phase 6 Ops', 'Rehearsal ops group', $2::uuid, false, true, 1)`,
    [grpOpsId, deptByKey.RECRUITMENT],
  );
  for (const cap of ["entry_create", "entry_own", "submission_create"]) {
    await client.query(
      `insert into public.authz_user_group_capabilities (group_id, capability, started_at, reason)
       values ($1::uuid, $2, '2025-01-01T00:00:00Z', 'Seed P6 cap')`,
      [grpOpsId, cap],
    );
  }
  await client.query(
    `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
     values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed P6 viewer')`,
    [grpOpsId, viewer.app],
  );

  // Projects, Teams, Recruiters (HRP Direct), Collaborator (CTV), and Vendor + Partner Account
  await client.query(
    `insert into public.direct_entry_projects (project_id, display_name, active, version)
     values
       ('prj_p6_a', 'Dự Án P6 Alpha', true, 1),
       ('prj_p6_b', 'Dự Án P6 Beta', true, 1),
       ('prj_p6_c', 'Dự Án P6 Gamma', true, 1)`,
  );

  const team1 = fxUuid();
  const team2 = fxUuid();
  await client.query(
    `insert into public.teams (team_id, code, display_name, active, version)
     values
       ($1::uuid, 'TEAM_P6_1', 'Team P6 North', true, 1),
       ($2::uuid, 'TEAM_P6_2', 'Team P6 South', true, 1)`,
    [team1, team2],
  );

  const recHrpA = fxUuid();
  const recHrpB = fxUuid();
  await client.query(
    `insert into public.recruiters (recruiter_id, display_name, active, version)
     values
       ($1::uuid, 'Recruiter HRP Alpha', true, 1),
       ($2::uuid, 'Recruiter HRP Beta', true, 1)`,
    [recHrpA, recHrpB],
  );
  for (const [recId, teamId] of [
    [recHrpA, team1],
    [recHrpB, team2],
  ]) {
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2024-01-01', true)`,
      [recId],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2024-01-01', true)`,
      [recId, teamId],
    );
  }

  // Collaborator (CTV)
  const collaboratorId = "ctv_p6_01";
  await client.query(
    `insert into public.collaborators (collaborator_id, display_name, active, version)
     values ($1, 'CTV Rehearsal P6', true, 1)`,
    [collaboratorId],
  );

  // Vendor + Vendor Recruiter + Partner Account (via real RPCs so partner_vendor_recruitment_summary works)
  const vendorId = "V_P6_REH";
  await callServiceRpc(
    client,
    "direct_entry_create_vendor",
    [admin.auth, admin.app, 0, vendorId, "Vendor Rehearsal P6", "2024-01-01", "Seed P6 vendor", fxKey("cv")],
    ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
  );
  const { rows: [vndRow] } = await client.query(
    `select rpm.recruiter_id::text, public.direct_entry_system_vendor_team_id()::text as team_id
       from public.recruiter_provider_memberships rpm
      where rpm.vendor_id = $1 and rpm.is_current = true
      limit 1`,
    [vendorId],
  );
  const recVendor = vndRow.recruiter_id;
  const teamVendor = vndRow.team_id;

  const pb = await callServiceRpc(
    client,
    "partner_account_provision_begin",
    [admin.auth, admin.app, "VENDOR", vendorId, "Begin P6 partner", fxKey("pb")],
    ["uuid", "uuid", "text", "text", "text", "text"],
  );
  const partnerAuth = fxUuid();
  await client.query("insert into auth.users (id, email) values ($1::uuid, 'partner.p6@p6rehearsal.local')", [
    partnerAuth,
  ]);
  const pf = await callServiceRpc(
    client,
    "partner_account_provision_finalize",
    [admin.auth, admin.app, "VENDOR", vendorId, pb.intent_id, pb.intent_token, partnerAuth, null, null, fxKey("pf")],
    ["uuid", "uuid", "text", "text", "uuid", "uuid", "uuid", "text", "timestamptz", "text"],
  );
  const partner = { auth: partnerAuth, app: pf.app_user_id, vendorId };

  const reasonId = fxUuid();
  await client.query(
    `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text)
     values ($1::uuid, $2::uuid, 'Phase 6 rehearsal seed reason')`,
    [reasonId, admin.app],
  );

  // Pre-existing canonical 0-episode profile (must survive backfill AND rollback 100% untouched!)
  const preExistingProfile = await callServiceRpc(
    client,
    "worker_identity_create_profile_guarded",
    [
      "PENDING_VERIFICATION",
      "Trần Văn Hồ Sơ Trống",
      "001999000001",
      "CCCD_12",
      "1993-02-14",
      "MALE",
      "0909990001",
      "Đà Nẵng",
      null,
      null,
      null,
      admin.app,
      "INTAKE_CREATE",
      reasonId,
      "Pre-existing zero-episode canonical profile",
    ],
    [
      "text", "text", "text", "text", "date", "text", "text", "text",
      "date", "text", "uuid", "uuid", "text", "uuid", "text",
    ],
  );

  // Submissions + entries + downstream links run inside ONE transaction so
  // DEFERRABLE `direct_entry_require_nonempty_submission` validates at COMMIT.
  await client.query("begin");
  let seededEntries;
  try {
  const submissions = {
    SUBMITTED: fxUuid(),
    DRAFT: fxUuid(),
    REVIEW: fxUuid(),
    DELETED: fxUuid(),
  };
  await client.query(
    `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at)
     values
       ($1::uuid, $5::uuid, 'SUBMITTED', now() - interval '60 days'),
       ($2::uuid, $5::uuid, 'DRAFT', null),
       ($3::uuid, $5::uuid, 'REVIEW', null),
       ($4::uuid, $5::uuid, 'DELETED', null)`,
    [submissions.SUBMITTED, submissions.DRAFT, submissions.REVIEW, submissions.DELETED, admin.app],
  );

  let empSeq = 1;
  seededEntries = [];

  const insertEntry = async ({
    tag,
    submissionState = "SUBMITTED",
    projectId = "prj_p6_a",
    firstWorkDate = dates.m1_d1,
    channel = "hrp_direct", // hrp_direct | hrp_ctv | vendor
    displayName,
    nationalId,
    dob = { state: "provided", value: "1995-05-05" },
    issuedAt = { state: "omitted" },
    gender = { state: "provided", value: "MALE" },
    employmentStatus = "ON",
    leaveDate = null,
    deletedAt = null,
    voidedAt = null,
    docTypes = [],
    qrMatched = false,
    withEditHistory = false,
  }) => {
    const candidateId = fxUuid();
    const entryId = fxUuid();
    const empCode = `hrp-2026-${String(empSeq++).padStart(6, "0")}`;

    const isVendor = channel === "vendor";
    const isCtv = channel === "hrp_ctv";
    const recruiterId = isVendor ? recVendor : projectId === "prj_p6_b" ? recHrpB : recHrpA;
    const teamId = isVendor ? teamVendor : projectId === "prj_p6_b" ? team2 : team1;
    const providerType = isVendor ? "vendor" : "hrp";
    const entryVendorId = isVendor ? vendorId : null;
    const entryCollabId = isCtv ? collaboratorId : null;

    await client.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [
      candidateId,
    ]);
    await client.query(
      `insert into public.direct_entries (
         entry_id, submission_id, candidate_id, created_by_user_id,
         project_id, first_work_date, employee_code, worker_details,
         recruiter_id, team_id, provider_type, vendor_id, collaborator_id, labor_type, version,
         deleted_at, voided_at, voided_by_user_id, void_reason_id
       ) values (
         $1::uuid, $2::uuid, $3::uuid, $4::uuid,
         $5, $6::date, $7, $8::jsonb,
         $9::uuid, $10::uuid, $11, $12, $13, 'TEMPORARY', 1,
         $14::timestamptz, $15::timestamptz, $16::uuid, $17::uuid
       )`,
      [
        entryId,
        submissions[submissionState],
        candidateId,
        admin.app,
        projectId,
        firstWorkDate,
        empCode,
        JSON.stringify({
          display_name: displayName,
          date_of_birth: dob,
          national_id_issued_at: issuedAt,
          gender,
          national_id: nationalId,
          address: { state: "provided", value: "Hà Nội" },
          phone: { state: "provided", value: "0901000001" },
        }),
        recruiterId,
        teamId,
        providerType,
        entryVendorId,
        entryCollabId,
        deletedAt,
        voidedAt,
        voidedAt ? admin.app : null,
        voidedAt ? reasonId : null,
      ],
    );

    if (employmentStatus) {
      if (firstWorkDate > dates.today_vn && employmentStatus === "ON") {
        await client.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, version, actor_user_id, reason_id
           ) values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
          [entryId, firstWorkDate, admin.app, reasonId],
        );
      } else {
        await client.query(
          `insert into public.direct_entry_employment_status_events (
             entry_id, status, effective_date, version, actor_user_id, reason_id
           ) values ($1::uuid, 'UNCONFIRMED', $2::date, 1, $3::uuid, $4::uuid)`,
          [entryId, firstWorkDate, admin.app, reasonId],
        );
        if (employmentStatus !== "UNCONFIRMED") {
          const effLeave = leaveDate ?? firstWorkDate;
          await client.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id
             ) values ($1::uuid, $2, $3::date, $4::date, $5, 2, $6::uuid, $7::uuid)`,
            [
              entryId,
              employmentStatus,
              employmentStatus === "OFF" ? effLeave : firstWorkDate,
              employmentStatus === "OFF" ? effLeave : null,
              employmentStatus === "OFF" ? "Nghỉ việc rehearsal" : null,
              admin.app,
              reasonId,
            ],
          );
        }
      }
    }

    let frontDocId = null;
    for (const docType of docTypes) {
      const docId = fxUuid();
      if (docType === "CCCD_FRONT") frontDocId = docId;
      await client.query(
        `insert into public.direct_entry_document_versions (
           document_id, candidate_id, document_type, version, idempotency_key,
           checksum_sha256, size_bytes, mime_type, storage_key,
           upload_status, scan_status, attempts, created_by_user_id
         ) values (
           $1::uuid, $2::uuid, $3, 1, $4,
           $5, 2048, 'image/jpeg', $6,
           'READY', 'CLEAN', 1, $7::uuid
         )`,
        [
          docId,
          candidateId,
          docType,
          `p6-doc-${docId}`,
          "a".repeat(64),
          `p1.6/${candidateId}/${docType}/1/${docId}`,
          admin.app,
        ],
      );
      await client.query(
        `insert into public.direct_entry_document_events (
           document_id, version, idempotency_key, request_hash,
           upload_status, scan_status, validation_status, attempts
         ) values ($1::uuid, 1, $2, $3, 'READY', 'CLEAN', 'VALIDATED', 1)`,
        [docId, `p6-docev-${docId}`, "b".repeat(64)],
      );
    }

    if (qrMatched && nationalId.state === "provided") {
      await client.query(
        `insert into public.direct_entry_cccd_reconciliations (
           entry_id, candidate_id, status, entered_national_id, qr_national_id,
           matched_document_id, matched_document_type, matched_document_version,
           resolved_at, resolved_by_user_id, resolution_action
         ) values (
           $1::uuid, $2::uuid, 'MATCHED_INITIAL', $3, $3,
           $4::uuid, 'CCCD_FRONT', 1, now(), $5::uuid, 'AUTO_MATCHED_INITIAL'
         )`,
        [entryId, candidateId, nationalId.value, frontDocId, admin.app],
      );
    }

    if (withEditHistory) {
      await client.query(
        `select public.direct_entry_write_revision(
           $1::uuid, $2::uuid, $3::uuid, null,
           public.worker_edit_history_snapshot($1::uuid), 1
         )`,
        [entryId, admin.app, reasonId],
      );
    }

    const rec = { tag, entryId, candidateId, empCode, projectId, channel, firstWorkDate, submissionState };
    seededEntries.push(rec);
    return rec;
  };

  // --- 1. Multi-episode worker: leading-zero 12-digit CCCD (001234567890),
  //        accented Vietnamese case/whitespace/NFD variants, A OFF -> B ON,
  //        docs (CCCD_FRONT/BACK + WORKER_PORTRAIT + EMPLOYMENT_CONTRACT), QR,
  //        worker_accounts + verified link + attendance + salary_advance + edit history ---
  const anhEp1 = await insertEntry({
    tag: "anh_ep1_off",
    projectId: "prj_p6_a",
    firstWorkDate: dates.m2_d1,
    channel: "hrp_direct",
    displayName: "Nguyễn Văn Ánh",
    nationalId: { state: "provided", value: "001234567890" },
    dob: { state: "provided", value: "1994-04-12" },
    employmentStatus: "OFF",
    leaveDate: dates.m2_d3,
    docTypes: ["CCCD_FRONT", "CCCD_BACK", "WORKER_PORTRAIT", "EMPLOYMENT_CONTRACT"],
    qrMatched: true,
    withEditHistory: true,
  });
  const anhEp2 = await insertEntry({
    tag: "anh_ep2_on",
    projectId: "prj_p6_b",
    firstWorkDate: dates.m1_d1,
    channel: "hrp_direct",
    displayName: "  NGUYE\u0302\u0303N   VĂN   ÁNH  ",
    nationalId: { state: "provided", value: "001234567890" },
    dob: { state: "provided", value: "12/04/1994" },
    employmentStatus: "ON",
    docTypes: ["EMPLOYMENT_CONTRACT"],
    withEditHistory: true,
  });

  // Linked worker_account (ACTIVE) + VERIFIED link + attendance + salary advance on anhEp2
  const workerAuthId = fxUuid();
  const workerAppUserId = fxUuid();
  const workerAccountId = fxUuid();
  const workerLoginCode = "nld_f60123456789abcdef0123456789abcd";
  await client.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
    workerAuthId,
    `${workerLoginCode}@worker.hrpartner.local`,
  ]);
  await client.query(
    `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
     values ($1::uuid, $2::uuid, 'Nguyễn Văn Ánh', true, false, 1)`,
    [workerAppUserId, workerAuthId],
  );
  await client.query(
    `insert into public.worker_accounts (
       worker_account_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name, account_state, activated_at
     ) values ($1::uuid, '001234567890', '7890', $2, $3::uuid, 'Nguyễn Văn Ánh', 'ACTIVE', now() - interval '20 days')`,
    [workerAccountId, workerLoginCode, workerAppUserId],
  );
  await client.query(
    `insert into public.worker_account_entry_links (
       worker_account_id, entry_id, link_state, verified_cccd_snapshot, verified_entry_version, verified_at, verified_by_app_user_id
     ) values ($1::uuid, $2::uuid, 'VERIFIED', '001234567890', 1, now(), $3::uuid)`,
    [workerAccountId, anhEp2.entryId, admin.app],
  );
  await client.query("set local salary_advance.write_marker = 'on'");
  await client.query(
    `insert into public.salary_advance_requests (
       request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content, created_by_user_id, last_actor_user_id
     ) values ($1::uuid, 'prj_p6_b', $2::uuid, 750000, 'Ứng lương rehearsal P6', $3::uuid, $3::uuid)`,
    [fxUuid(), anhEp2.entryId, admin.app],
  );
  await client.query("set local salary_advance.write_marker = 'off'");
  await client.query(
    `insert into public.worker_attendance_events (
       event_id, worker_account_id, entry_id, employee_code_snapshot, project_id, project_version_snapshot,
       punch_type, shift_business_date, recorded_at, latitude, longitude, accuracy_meters, gps_captured_at,
       project_latitude_snapshot, project_longitude_snapshot, radius_meters_used, distance_meters_exact,
       client_request_id, request_fingerprint
     ) values (
       $1::uuid, $2::uuid, $3::uuid, $4, 'prj_p6_b', 1,
       'CHECK_IN', $5::date, ($5::date::text || 'T01:00:00Z')::timestamptz,
       21.0285, 105.8542, 10.0, ($5::date::text || 'T01:00:00Z')::timestamptz,
       21.0285, 105.8542, 200, 0.0, $6::uuid, $7
     )`,
    [fxUuid(), workerAccountId, anhEp2.entryId, anhEp2.empCode, dates.m1_d2, fxUuid(), "c".repeat(64)],
  );

  // --- 2. Active A + B transfer pair (both ON, different projects, historical CONFIRMED) ---
  await insertEntry({
    tag: "pair_ab_a",
    projectId: "prj_p6_a",
    firstWorkDate: dates.m1_d1,
    channel: "hrp_direct",
    displayName: "Phạm Thị Lan",
    nationalId: { state: "provided", value: "001095100201" },
    dob: { state: "provided", value: "1996-08-20" },
    gender: { state: "provided", value: "FEMALE" },
    employmentStatus: "ON",
  });
  await insertEntry({
    tag: "pair_ab_b",
    projectId: "prj_p6_b",
    firstWorkDate: dates.m0_d1,
    channel: "hrp_ctv",
    displayName: "PHẠM THỊ LAN",
    nationalId: { state: "provided", value: "001095100201" },
    dob: { state: "provided", value: "1996-08-20" },
    gender: { state: "provided", value: "FEMALE" },
    employmentStatus: "ON",
  });

  // --- 3. Future-dated episode (A already ON in M-1, B future +5d in M0/next) ---
  await insertEntry({
    tag: "future_ep1_active",
    projectId: "prj_p6_a",
    firstWorkDate: dates.m1_d2,
    channel: "vendor",
    displayName: "Trần Văn Hùng",
    nationalId: { state: "provided", value: "001095100202" },
    dob: { state: "provided", value: "1992-03-11" },
    employmentStatus: "ON",
  });
  await insertEntry({
    tag: "future_ep2_future",
    projectId: "prj_p6_b",
    firstWorkDate: dates.future_5d_vn,
    channel: "hrp_direct",
    displayName: "Trần Văn Hùng",
    nationalId: { state: "provided", value: "001095100202" },
    dob: { state: "provided", value: "1992-03-11" },
    employmentStatus: "ON",
  });

  // --- 4. A/B/C parallel active episodes across 3 projects & 3 channels & 3 months ---
  await insertEntry({
    tag: "abc_ep1_a",
    projectId: "prj_p6_a",
    firstWorkDate: dates.m2_d2,
    channel: "hrp_direct",
    displayName: "Hoàng Văn Nam",
    nationalId: { state: "provided", value: "001095100203" },
    dob: { state: "provided", value: "1990-11-05" },
    employmentStatus: "ON",
  });
  await insertEntry({
    tag: "abc_ep2_b",
    projectId: "prj_p6_b",
    firstWorkDate: dates.m1_d3,
    channel: "hrp_ctv",
    displayName: "Hoàng Văn Nam",
    nationalId: { state: "provided", value: "001095100203" },
    dob: { state: "provided", value: "1990-11-05" },
    employmentStatus: "ON",
  });
  await insertEntry({
    tag: "abc_ep3_c",
    projectId: "prj_p6_c",
    firstWorkDate: dates.m0_d1,
    channel: "vendor",
    displayName: "Hoàng Văn Nam",
    nationalId: { state: "provided", value: "001095100203" },
    dob: { state: "provided", value: "1990-11-05" },
    employmentStatus: "ON",
  });

  // --- 5. Single CCCD-12 episodes (VERIFIED QR + PENDING_VERIFICATION UNCONFIRMED + OFF) ---
  await insertEntry({
    tag: "single_qr_verified",
    projectId: "prj_p6_a",
    firstWorkDate: dates.m2_d2,
    channel: "hrp_ctv",
    displayName: "Đỗ Thị Mai",
    nationalId: { state: "provided", value: "001095100101" },
    dob: { state: "provided", value: "1997-01-19" },
    issuedAt: { state: "provided", value: "29/02/2024" },
    gender: { state: "provided", value: "FEMALE" },
    employmentStatus: "ON",
    docTypes: ["CCCD_FRONT", "CCCD_BACK", "WORKER_PORTRAIT"],
    qrMatched: true,
    withEditHistory: true,
  });
  await insertEntry({
    tag: "single_unconfirmed",
    projectId: "prj_p6_c",
    firstWorkDate: dates.m0_d1,
    channel: "hrp_direct",
    displayName: "Bùi Văn Khôi",
    nationalId: { state: "provided", value: "001095100102" },
    dob: { state: "provided", value: "1998-06-09" },
    employmentStatus: "UNCONFIRMED",
  });
  await insertEntry({
    tag: "single_no_dob_off",
    projectId: "prj_p6_b",
    firstWorkDate: dates.m2_d3,
    channel: "vendor",
    displayName: "Vũ Thị Hoa",
    nationalId: { state: "provided", value: "001095100103" },
    dob: { state: "provided", value: "2002-28-12" },
    issuedAt: { state: "provided", value: "29/02/2023" },
    gender: { state: "provided", value: "FEMALE" },
    employmentStatus: "OFF",
    leaveDate: dates.m1_d1,
  });

  // --- 6. Conflicting names on same CCCD -> REVIEW_IDENTITY_CONFLICT hold ---
  await insertEntry({
    tag: "conflict_name_1",
    projectId: "prj_p6_a",
    firstWorkDate: dates.m2_d1,
    channel: "hrp_direct",
    displayName: "Lê Văn Cường",
    nationalId: { state: "provided", value: "001095100301" },
    dob: { state: "provided", value: "1991-10-10" },
    employmentStatus: "OFF",
    leaveDate: dates.m2_d3,
  });
  await insertEntry({
    tag: "conflict_name_2",
    projectId: "prj_p6_b",
    firstWorkDate: dates.m1_d2,
    channel: "vendor",
    displayName: "Lê Văn Dũng",
    nationalId: { state: "provided", value: "001095100301" },
    dob: { state: "provided", value: "1991-10-10" },
    employmentStatus: "ON",
  });

  // --- 7. Missing DOB in multi-episode CCCD cluster -> REVIEW_MISSING_DOB hold ---
  await insertEntry({
    tag: "missing_dob_1",
    projectId: "prj_p6_a",
    firstWorkDate: dates.m2_d3,
    channel: "hrp_ctv",
    displayName: "Trịnh Thị Nga",
    nationalId: { state: "provided", value: "001095100302" },
    dob: { state: "provided", value: "1996-07-20" },
    gender: { state: "provided", value: "FEMALE" },
    employmentStatus: "OFF",
    leaveDate: dates.m1_d1,
  });
  await insertEntry({
    tag: "missing_dob_2",
    projectId: "prj_p6_c",
    firstWorkDate: dates.m1_d3,
    channel: "hrp_direct",
    displayName: "Trịnh Thị Nga",
    nationalId: { state: "provided", value: "001095100302" },
    dob: { state: "provided", value: "31/02/2024" },
    gender: { state: "provided", value: "FEMALE" },
    employmentStatus: "ON",
  });

  // --- 8. Valid 9-digit CMND (LEGACY_CMND_9) ---
  await insertEntry({
    tag: "cmnd9_valid_on",
    projectId: "prj_p6_a",
    firstWorkDate: dates.m2_d1,
    channel: "hrp_direct",
    displayName: "Ngô Văn Cũ",
    nationalId: { state: "provided", value: "246813579" },
    dob: { state: "provided", value: "1988-09-12" },
    employmentStatus: "ON",
  });
  await insertEntry({
    tag: "cmnd9_valid_off",
    projectId: "prj_p6_b",
    firstWorkDate: dates.m1_d1,
    channel: "vendor",
    displayName: "Phan Thị Xưa",
    nationalId: { state: "provided", value: "135792468" },
    dob: { state: "provided", value: "1987-12-03" },
    gender: { state: "provided", value: "FEMALE" },
    employmentStatus: "OFF",
    leaveDate: dates.m1_d3,
  });

  // --- 9. Invalid 000000000 CMND + Missing CCCD (MISSING_OR_INVALID_CCCD) ---
  await insertEntry({
    tag: "cmnd9_zeros_invalid",
    projectId: "prj_p6_a",
    firstWorkDate: dates.m1_d2,
    channel: "hrp_ctv",
    displayName: "Đặng Văn Không",
    nationalId: { state: "provided", value: "000000000" },
    dob: { state: "provided", value: "1994-02-22" },
    employmentStatus: "ON",
  });
  await insertEntry({
    tag: "missing_cccd",
    projectId: "prj_p6_c",
    firstWorkDate: dates.m0_d1,
    channel: "hrp_direct",
    displayName: "Lý Thị Thiếu",
    nationalId: { state: "omitted" },
    dob: { state: "provided", value: "1999-05-01" },
    gender: { state: "provided", value: "FEMALE" },
    employmentStatus: "OFF",
    leaveDate: dates.m0_d1,
  });

  // --- 10. Excluded lifecycle rows: DRAFT, REVIEW, VOIDED, DELETED ---
  await insertEntry({
    tag: "excluded_draft",
    submissionState: "DRAFT",
    projectId: "prj_p6_a",
    firstWorkDate: dates.m0_d1,
    channel: "hrp_direct",
    displayName: "Hồ Sơ Nháp",
    nationalId: { state: "provided", value: "001095100401" },
    employmentStatus: "UNCONFIRMED",
  });
  await insertEntry({
    tag: "excluded_review",
    submissionState: "REVIEW",
    projectId: "prj_p6_b",
    firstWorkDate: dates.m0_d1,
    channel: "hrp_direct",
    displayName: "Hồ Sơ Chờ Duyệt",
    nationalId: { state: "provided", value: "001095100402" },
    employmentStatus: "UNCONFIRMED",
  });
  await insertEntry({
    tag: "excluded_voided",
    submissionState: "SUBMITTED",
    projectId: "prj_p6_a",
    firstWorkDate: dates.m1_d1,
    channel: "hrp_direct",
    displayName: "Hồ Sơ Đã Hủy",
    nationalId: { state: "provided", value: "001095100403" },
    employmentStatus: "OFF",
    voidedAt: new Date().toISOString(),
  });
  await insertEntry({
    tag: "excluded_deleted",
    submissionState: "DELETED",
    projectId: "prj_p6_c",
    firstWorkDate: dates.m2_d1,
    channel: "vendor",
    displayName: "Hồ Sơ Đã Xóa",
    nationalId: { state: "provided", value: "001095100404" },
    employmentStatus: "OFF",
  });

  void anhEp1;
  await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }

  return {
    dates,
    periods: [
      { key: dates.m2_key, from: dates.m2_start, to: dates.m2_end },
      { key: dates.m1_key, from: dates.m1_start, to: dates.m1_end },
      { key: dates.m0_key, from: dates.m0_start, to: dates.m0_end },
    ],
    actors: { admin, viewer, partner },
    preExistingProfile: {
      workerId: preExistingProfile.worker_id,
      workerCode: preExistingProfile.worker_code,
    },
    seededEntryCount: seededEntries.length,
    seededEntries,
  };
}

function assertOverviewArithmeticInvariants(ov, label) {
  const kpiSum =
    ov.kpi.working_count + ov.kpi.waiting_count + ov.kpi.left_count + ov.kpi.unknown_count;
  if (kpiSum !== ov.kpi.eligible_episode_total) {
    throw new Error(`${label}: kpi status sum (${kpiSum}) !== eligible_episode_total (${ov.kpi.eligible_episode_total})`);
  }
  if (ov.hiring_pace.total_hired !== ov.kpi.hired_in_period_count) {
    throw new Error(`${label}: hiring_pace.total_hired !== kpi.hired_in_period_count`);
  }
  const chSum = ov.breakdowns.by_channel.reduce((acc, r) => acc + r.count, 0);
  if (chSum !== ov.kpi.hired_in_period_count) {
    throw new Error(`${label}: by_channel sum (${chSum}) !== hired_in_period_count (${ov.kpi.hired_in_period_count})`);
  }
  if (ov.meta.dedupe_key !== undefined && ov.meta.dedupe_key !== "entry_id") {
    throw new Error(`${label}: unexpected meta.dedupe_key=${ov.meta.dedupe_key}`);
  }
}

/**
 * Captures a complete, PII-safe reconciliation snapshot across identity, episodes,
 * legacy hrp- resolution, downstream operational tables, edit history/permissions,
 * recruitment counts by source & period (SQL + live RPCs), and trigger health.
 */
export async function captureReconciliationSnapshot(client, options = {}) {
  const { actors = null, periods = null, preExistingWorkerId = null } = options;

  const { rows: [anchor] } = await client.query(`
    with d as (select public.direct_entry_authorization_date() as today_vn)
    select
      d.today_vn::text as today_vn,
      (d.today_vn - 30)::text as hist_from,
      d.today_vn::text as hist_to
    from d
  `);

  const targetPeriods = Array.isArray(periods) ? periods : [];

  // 1. Identity & canonical tables
  const { rows: [idRow] } = await client.query(`
    select
      (select count(*)::int from public.worker_profiles) as total_profiles,
      (select count(*)::int from public.worker_profiles where merged_into_worker_id is null) as active_profiles,
      (select count(*)::int from public.worker_profiles where identity_status = 'VERIFIED' and merged_into_worker_id is null) as verified_profiles,
      (select count(*)::int from public.worker_profiles where identity_status = 'PENDING_VERIFICATION' and merged_into_worker_id is null) as pending_profiles,
      (select count(*)::int from public.worker_profiles where identity_status = 'LEGACY_UNVERIFIED' and merged_into_worker_id is null) as legacy_unverified_profiles,
      (select count(*)::int from public.worker_profiles wp
        where wp.merged_into_worker_id is null
          and not exists (select 1 from public.direct_entries de where de.worker_id = wp.worker_id and de.deleted_at is null and de.voided_at is null)
      ) as zero_episode_profiles,
      (select coalesce(max(last_value), 0)::int from public.worker_code_counters where counter_key = 'NLD') as counter_last_value,
      (select count(*)::int from public.worker_code_aliases) as total_aliases,
      (select count(*)::int from public.worker_code_aliases where alias_kind = 'LEGACY_ENTRY_CODE' and is_active = true) as active_legacy_aliases,
      (select count(*)::int from public.worker_code_aliases where alias_kind = 'MERGED_WORKER_CODE' and is_active = true) as active_merged_aliases,
      (select count(*)::int from public.worker_identity_review_holds where hold_status = 'OPEN') as open_holds,
      (select count(*)::int from public.worker_identity_review_holds where hold_status = 'OPEN' and hold_reason = 'LEGACY_IDENTITY_CONFLICT') as open_holds_conflict,
      (select count(*)::int from public.worker_identity_review_holds where hold_status = 'OPEN' and hold_reason = 'LEGACY_MISSING_DOB') as open_holds_missing_dob,
      (select count(*)::int from public.worker_identity_review_holds where hold_status = 'OPEN' and hold_reason = 'AMBIGUOUS_MULTI_SOURCE_TRANSFER') as open_holds_transfer,
      (select count(*)::int from public.worker_identity_review_holds where hold_status = 'RESOLVED') as resolved_holds,
      (select count(*)::int from public.worker_profile_revisions) as profile_revisions,
      (select count(*)::int from public.worker_identity_transfer_notifications) as transfer_notifications
  `);

  let preExistingIntact = null;
  if (preExistingWorkerId) {
    const { rows: preRows } = await client.query(
      `select worker_id::text, worker_code, identity_status, version,
              (select count(*)::int from public.direct_entries de where de.worker_id = wp.worker_id) as linked_entries
         from public.worker_profiles wp
        where wp.worker_id = $1::uuid`,
      [preExistingWorkerId],
    );
    preExistingIntact = preRows[0] ?? null;
  }

  // 2. Episodes breakdown & immutable row fingerprint (all columns except worker_id!)
  const { rows: [epRow] } = await client.query(`
    with base as (
      select
        e.entry_id,
        e.employee_code,
        e.project_id,
        e.first_work_date,
        e.worker_id,
        e.provider_type,
        e.vendor_id,
        e.collaborator_id,
        e.version,
        e.updated_at,
        e.deleted_at,
        e.voided_at,
        e.intake_confirmation_status,
        e.intake_confirmed_at,
        e.transfer_source_entry_id,
        e.transfer_activation_pending,
        e.worker_details,
        s.state as submission_state,
        (s.state = 'DELETED' or e.deleted_at is not null or e.voided_at is not null) as is_deleted_or_voided,
        coalesce(st.status, 'UNKNOWN') as employment_status,
        (e.first_work_date > (pg_catalog.now() at time zone 'Asia/Ho_Chi_Minh')::date) as is_future
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
      left join lateral (
        select ev.status
          from public.direct_entry_employment_status_events ev
         where ev.entry_id = e.entry_id
           and not exists (
             select 1 from public.direct_entry_employment_status_events sup
              where sup.supersedes_event_id = ev.event_id
           )
         order by
           (ev.effective_date <= (pg_catalog.now() at time zone 'Asia/Ho_Chi_Minh')::date) desc,
           ev.effective_date desc,
           ev.version desc
         limit 1
      ) st on true
    )
    select
      count(*)::int as total,
      count(*) filter (where worker_id is not null)::int as mapped,
      count(*) filter (where worker_id is null)::int as unmapped,
      count(*) filter (where not is_deleted_or_voided and submission_state = 'SUBMITTED')::int as active_submitted,
      count(*) filter (where not is_deleted_or_voided and submission_state = 'DRAFT')::int as draft,
      count(*) filter (where not is_deleted_or_voided and submission_state = 'REVIEW')::int as review,
      count(*) filter (where voided_at is not null)::int as voided,
      count(*) filter (where submission_state = 'DELETED' or deleted_at is not null)::int as deleted_rows,
      count(*) filter (where not is_deleted_or_voided and submission_state = 'SUBMITTED' and employment_status = 'ON' and not is_future)::int as active_on_started,
      count(*) filter (where not is_deleted_or_voided and submission_state = 'SUBMITTED' and employment_status = 'ON' and is_future)::int as active_on_future,
      count(*) filter (where not is_deleted_or_voided and submission_state = 'SUBMITTED' and employment_status = 'OFF')::int as active_off,
      count(*) filter (where not is_deleted_or_voided and submission_state = 'SUBMITTED' and employment_status = 'UNCONFIRMED')::int as active_unconfirmed,
      count(*) filter (where not is_deleted_or_voided and submission_state = 'SUBMITTED' and employment_status = 'UNKNOWN')::int as active_unknown,
      count(*) filter (where intake_confirmation_status = 'CONFIRMED')::int as intake_confirmed,
      count(*) filter (where intake_confirmation_status = 'PENDING')::int as intake_pending,
      count(*) filter (where transfer_activation_pending = true)::int as transfer_activation_pending,
      encode(
        sha256(
          convert_to(
            coalesce(
              string_agg(
                concat_ws('|',
                  entry_id::text,
                  employee_code,
                  project_id,
                  first_work_date::text,
                  provider_type,
                  coalesce(vendor_id, ''),
                  coalesce(collaborator_id, ''),
                  version::text,
                  to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
                  coalesce(to_char(deleted_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), ''),
                  coalesce(to_char(voided_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), ''),
                  intake_confirmation_status,
                  coalesce(to_char(intake_confirmed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), ''),
                  coalesce(transfer_source_entry_id::text, ''),
                  transfer_activation_pending::text,
                  worker_details::text
                ),
                E'\n' order by entry_id asc
              ),
              ''
            ),
            'UTF8'
          )
        ),
        'hex'
      ) as immutable_fingerprint_sha256
    from base
  `);

  // 3. 100% Legacy hrp- & canonical NLD- code resolution via worker_identity_resolve_code
  const { rows: allCodes } = await client.query(
    "select entry_id::text, employee_code, worker_id::text from public.direct_entries order by entry_id asc",
  );
  const { rows: allWorkerCodes } = await client.query(
    "select worker_id::text, worker_code from public.worker_profiles where merged_into_worker_id is null order by worker_code asc",
  );

  let resolvedFound = 0;
  let resolvedViaAlias = 0;
  let resolvedDirectMapped = 0;
  let resolvedUnmapped = 0;
  let unresolved = 0;
  let mismatchedTargets = 0;
  let nldResolvedFound = 0;

  await client.query("begin; set local statement_timeout = '30s'; set local role service_role");
  try {
    const { rows: hrpResRows } = await client.query(`
      select e.entry_id::text as expected_entry_id,
             e.worker_id::text as expected_worker_id,
             public.worker_identity_resolve_code(e.employee_code) as res
        from (select unnest($1::uuid[]) as entry_id, unnest($2::text[]) as employee_code, unnest($3::uuid[]) as worker_id) e
    `, [
      allCodes.map((r) => r.entry_id),
      allCodes.map((r) => r.employee_code),
      allCodes.map((r) => r.worker_id),
    ]);
    for (const r of hrpResRows) {
      const res = r.res;
      if (!res?.found) {
        unresolved += 1;
        continue;
      }
      resolvedFound += 1;
      if (res.entry_id !== r.expected_entry_id || (res.worker_id ?? null) !== (r.expected_worker_id ?? null)) {
        mismatchedTargets += 1;
      }
      if (res.resolution_kind === "LEGACY_ENTRY_CODE") resolvedViaAlias += 1;
      else if (res.resolution_kind === "DIRECT_ENTRY_MAPPED") resolvedDirectMapped += 1;
      else if (res.resolution_kind === "UNMAPPED_LEGACY_ENTRY") resolvedUnmapped += 1;
    }

    if (allWorkerCodes.length > 0) {
      const { rows: nldResRows } = await client.query(`
        select w.worker_id::text as expected_worker_id,
               public.worker_identity_resolve_code(w.worker_code) as res
          from (select unnest($1::uuid[]) as worker_id, unnest($2::text[]) as worker_code) w
      `, [
        allWorkerCodes.map((r) => r.worker_id),
        allWorkerCodes.map((r) => r.worker_code),
      ]);
      for (const r of nldResRows) {
        if (r.res?.found && r.res?.worker_id === r.expected_worker_id) {
          nldResolvedFound += 1;
        }
      }
    }
    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }

  // 4. Downstream operational tables + fingerprints
  const { rows: [downRow] } = await client.query(`
    select
      (select count(*)::int from public.worker_accounts) as accounts_total,
      (select count(*)::int from public.worker_accounts where account_state = 'ACTIVE') as accounts_active,
      (select count(*)::int from public.worker_accounts where account_state = 'LOCKED') as accounts_locked,
      (select count(*)::int from public.worker_accounts where account_state = 'PROVISIONING') as accounts_provisioning,
      (select count(*)::int from public.worker_account_entry_links) as links_total,
      (select count(*)::int from public.worker_account_entry_links where link_state = 'VERIFIED') as links_verified,
      (select count(*)::int from public.worker_account_events) as account_events_total,
      (select encode(sha256(convert_to(coalesce(string_agg(concat_ws('|', worker_account_id::text, cccd_normalized, account_state), E'\n' order by worker_account_id), ''), 'UTF8')), 'hex') from public.worker_accounts) as accounts_hash,
      (select encode(sha256(convert_to(coalesce(string_agg(concat_ws('|', link_id::text, worker_account_id::text, entry_id::text, link_state, verified_cccd_snapshot), E'\n' order by link_id), ''), 'UTF8')), 'hex') from public.worker_account_entry_links) as links_hash,
      (select count(*)::int from public.worker_attendance_events) as attendance_total,
      (select count(distinct entry_id)::int from public.worker_attendance_events) as attendance_distinct_entries,
      (select encode(sha256(convert_to(coalesce(string_agg(concat_ws('|', event_id::text, worker_account_id::text, entry_id::text, punch_type, shift_business_date::text), E'\n' order by event_id), ''), 'UTF8')), 'hex') from public.worker_attendance_events) as attendance_hash,
      (select count(*)::int from public.salary_advance_requests) as salary_adv_total,
      (select coalesce(sum(requested_amount_vnd), 0)::bigint::text from public.salary_advance_requests) as salary_adv_sum_vnd,
      (select count(distinct worker_entry_id)::int from public.salary_advance_requests) as salary_adv_distinct_entries,
      (select encode(sha256(convert_to(coalesce(string_agg(concat_ws('|', request_id::text, worker_entry_id::text, requested_amount_vnd::text, request_state), E'\n' order by request_id), ''), 'UTF8')), 'hex') from public.salary_advance_requests) as salary_adv_hash,
      (select count(*)::int from public.direct_entry_document_versions) as doc_versions_total,
      (select count(*)::int from public.direct_entry_document_versions where document_type = 'CCCD_FRONT') as doc_cccd_front,
      (select count(*)::int from public.direct_entry_document_versions where document_type = 'CCCD_BACK') as doc_cccd_back,
      (select count(*)::int from public.direct_entry_document_versions where document_type = 'WORKER_PORTRAIT') as doc_portrait,
      (select count(*)::int from public.direct_entry_document_versions where document_type = 'EMPLOYMENT_CONTRACT') as doc_contract,
      (select count(*)::int from public.direct_entry_current_documents) as current_docs_total,
      (select count(*)::int from public.direct_entry_cccd_reconciliations) as cccd_reconciliations_total,
      (select count(*)::int from public.direct_entry_employment_status_events) as status_events_total,
      (select count(distinct entry_id)::int from public.direct_entry_employment_status_events) as status_events_distinct_entries,
      (select encode(sha256(convert_to(coalesce(string_agg(concat_ws('|', event_id::text, entry_id::text, status, effective_date::text, version::text), E'\n' order by event_id), ''), 'UTF8')), 'hex') from public.direct_entry_employment_status_events) as status_events_hash,
      (select count(*)::int from public.direct_entry_revisions) as entry_revisions_total,
      (select count(*)::int from public.direct_entry_worker_revision_snapshots) as entry_revision_snapshots_total
  `);

  // 5. History & permission checks via live RPCs
  const historyAndPerms = {
    entryRevisionsTotal: downRow.entry_revisions_total,
    entryRevisionSnapshotsTotal: downRow.entry_revision_snapshots_total,
    workerEditHistorySearchCount: null,
    workerEditHistoryRevisionIds: null,
    profileEditHistoryCount: null,
    nonAdminDeniedHistory: null,
    nonAdminDeniedHolds: null,
  };

  if (actors?.admin) {
    const histRes = await callServiceRpc(
      client,
      "worker_edit_history_search",
      [actors.admin.auth, actors.admin.app, null, null, anchor.hist_from, anchor.hist_to, null, null, null, 100, null, null],
      ["uuid", "uuid", "text", "text", "date", "date", "text", "text", "text", "integer", "text", "text"],
    );
    const revIds = (histRes?.rows ?? []).map((r) => r.revision_id).sort();
    historyAndPerms.workerEditHistorySearchCount = revIds.length;
    historyAndPerms.workerEditHistoryRevisionIds = revIds;

    const profHist = await callServiceRpc(
      client,
      "worker_identity_list_profile_edit_history",
      [actors.admin.app, null, null, 100],
      ["uuid", "text", "uuid", "integer"],
    );
    historyAndPerms.profileEditHistoryCount = (profHist?.items ?? []).length;
  }

  if (actors?.viewer) {
    const deniedHist = await tryServiceRpc(
      client,
      "worker_edit_history_search",
      [actors.viewer.auth, actors.viewer.app, null, null, anchor.hist_from, anchor.hist_to, null, null, null, 10, null, null],
      ["uuid", "uuid", "text", "text", "date", "date", "text", "text", "text", "integer", "text", "text"],
    );
    historyAndPerms.nonAdminDeniedHistory = !deniedHist.ok && deniedHist.code === "42501";

    const deniedHolds = await tryServiceRpc(
      client,
      "worker_identity_list_review_holds",
      [actors.viewer.app, "OPEN", 20],
      ["uuid", "text", "integer"],
    );
    historyAndPerms.nonAdminDeniedHolds = !deniedHolds.ok && deniedHolds.code === "42501";
  }

  // 6. Recruitment counts by source (hrp_direct, hrp_ctv, vendor) & period (SQL + 3 live RPCs)
  const { rows: sqlRecruitRows } = await client.query(`
    select
      to_char(date_trunc('month', coalesce((e.intake_confirmed_at at time zone 'Asia/Ho_Chi_Minh')::date, e.first_work_date))::date, 'YYYY-MM') as period_key,
      case
        when e.provider_type = 'vendor' then 'vendor'
        when e.collaborator_id is not null then 'hrp_ctv'
        else 'hrp_direct'
      end as channel,
      count(*)::int as cnt
    from public.direct_entries e
    join public.direct_entry_submissions s on s.submission_id = e.submission_id
    where s.state = 'SUBMITTED'
      and e.deleted_at is null
      and e.voided_at is null
      and e.intake_confirmation_status = 'CONFIRMED'
    group by 1, 2
    order by 1 asc, 2 asc
  `);

  const sqlByPeriodAndChannel = {};
  const sqlTotalsByChannel = { hrp_direct: 0, hrp_ctv: 0, vendor: 0 };
  for (const r of sqlRecruitRows) {
    sqlByPeriodAndChannel[r.period_key] ??= { hrp_direct: 0, hrp_ctv: 0, vendor: 0, total: 0 };
    sqlByPeriodAndChannel[r.period_key][r.channel] = r.cnt;
    sqlByPeriodAndChannel[r.period_key].total += r.cnt;
    sqlTotalsByChannel[r.channel] = (sqlTotalsByChannel[r.channel] ?? 0) + r.cnt;
  }

  const scopedFactsByPeriod = {};
  const reportingOverviewByPeriod = {};
  let partnerVendorSummary = null;

  if (actors?.admin) {
    for (const p of targetPeriods) {
      const facts = await callServiceRpc(
        client,
        "direct_entry_reporting_scoped_facts",
        [actors.admin.auth, actors.admin.app, JSON.stringify({ from: p.from, to: p.to })],
        ["uuid", "uuid", "jsonb"],
      );
      const rows = facts?.facts ?? [];
      const entryIds = rows.map((f) => f.entry_id).sort();
      const byChannel = { hrp_direct: 0, hrp_ctv: 0, vendor: 0 };
      for (const f of rows) {
        const ch =
          f.recruitment_channel ??
          (f.provider_type === "vendor"
            ? "vendor"
            : f.collaborator_id
              ? "hrp_ctv"
              : "hrp_direct");
        byChannel[ch] += 1;
      }
      scopedFactsByPeriod[p.key] = {
        total: rows.length,
        byChannel,
        entryIdsHash: sha256Hex(entryIds.join(",")),
      };

      const ov = await callServiceRpc(
        client,
        "direct_entry_reporting_overview",
        [actors.admin.auth, actors.admin.app, p.from, p.to, "all"],
        ["uuid", "uuid", "date", "date", "text"],
      );
      assertOverviewArithmeticInvariants(ov, `reporting_overview[${p.key}]`);
      const ovChannels = { hrp_direct: 0, hrp_ctv: 0, vendor: 0 };
      for (const item of ov.breakdowns.by_channel) {
        ovChannels[item.key] = item.count;
      }
      reportingOverviewByPeriod[p.key] = {
        hiredInPeriod: ov.kpi.hired_in_period_count,
        workingCount: ov.kpi.working_count,
        waitingCount: ov.kpi.waiting_count,
        leftCount: ov.kpi.left_count,
        unknownCount: ov.kpi.unknown_count,
        eligibleEpisodeTotal: ov.kpi.eligible_episode_total,
        byChannel: ovChannels,
      };
    }
  }

  if (actors?.partner && targetPeriods.length > 0) {
    const firstFrom = targetPeriods[0].from;
    const lastTo = targetPeriods[targetPeriods.length - 1].to;
    const pv = await callServiceRpc(
      client,
      "partner_vendor_recruitment_summary",
      [actors.partner.auth, actors.partner.app, firstFrom, lastTo, null, "month"],
      ["uuid", "uuid", "date", "date", "text", "text"],
    );
    partnerVendorSummary = {
      vendorId: pv.vendor_id,
      totalWorkers: pv.total_workers,
      onCount: pv.on_count,
      offCount: pv.off_count,
      unconfirmedCount: pv.unconfirmed_count,
      byPeriod: Object.fromEntries(
        (pv.by_period ?? []).map((x) => [
          x.period_key,
          { total: x.total_workers, on: x.on_count, off: x.off_count, unconfirmed: x.unconfirmed_count },
        ]),
      ),
    };
  }

  // 7. Monitored trigger integrity check
  const triggers = {};
  for (const trg of MONITORED_TRIGGERS) {
    const { rows: [tRow] } = await client.query(
      `select tgenabled from pg_catalog.pg_trigger where tgrelid = $1::regclass and tgname = $2 and not tgisinternal`,
      [trg.table, trg.name],
    );
    triggers[trg.name] = tRow?.tgenabled ?? "MISSING";
  }

  return {
    capturedAt: new Date().toISOString(),
    todayVn: anchor.today_vn,
    identity: {
      totalProfiles: idRow.total_profiles,
      activeProfiles: idRow.active_profiles,
      byStatus: {
        VERIFIED: idRow.verified_profiles,
        PENDING_VERIFICATION: idRow.pending_profiles,
        LEGACY_UNVERIFIED: idRow.legacy_unverified_profiles,
      },
      zeroEpisodeProfiles: idRow.zero_episode_profiles,
      preExistingProfileIntact: preExistingIntact,
      counterLastValue: idRow.counter_last_value,
      totalAliases: idRow.total_aliases,
      activeLegacyAliases: idRow.active_legacy_aliases,
      activeMergedAliases: idRow.active_merged_aliases,
      openHolds: idRow.open_holds,
      openHoldsByReason: {
        LEGACY_IDENTITY_CONFLICT: idRow.open_holds_conflict,
        LEGACY_MISSING_DOB: idRow.open_holds_missing_dob,
        AMBIGUOUS_MULTI_SOURCE_TRANSFER: idRow.open_holds_transfer,
      },
      resolvedHolds: idRow.resolved_holds,
      profileRevisions: idRow.profile_revisions,
      transferNotifications: idRow.transfer_notifications,
    },
    episodes: {
      total: epRow.total,
      mapped: epRow.mapped,
      unmapped: epRow.unmapped,
      byLifecycle: {
        activeSubmitted: epRow.active_submitted,
        draft: epRow.draft,
        review: epRow.review,
        voided: epRow.voided,
        deleted: epRow.deleted_rows,
      },
      activeByEmploymentStatus: {
        ON_STARTED: epRow.active_on_started,
        ON_FUTURE: epRow.active_on_future,
        ON_TOTAL: epRow.active_on_started + epRow.active_on_future,
        OFF: epRow.active_off,
        UNCONFIRMED: epRow.active_unconfirmed,
        UNKNOWN: epRow.active_unknown,
      },
      byIntakeConfirmation: {
        CONFIRMED: epRow.intake_confirmed,
        PENDING: epRow.intake_pending,
        transferActivationPending: epRow.transfer_activation_pending,
      },
      immutableFingerprintSha256: epRow.immutable_fingerprint_sha256,
    },
    legacyCodeResolution: {
      totalCodes: allCodes.length,
      resolvedFound,
      resolvedPercent: allCodes.length === 0 ? 100 : Math.round((resolvedFound / allCodes.length) * 10000) / 100,
      resolvedViaAlias,
      resolvedDirectMapped,
      resolvedUnmapped,
      unresolved,
      mismatchedTargets,
      nldTotal: allWorkerCodes.length,
      nldResolvedFound,
    },
    downstream: {
      workerAccounts: {
        total: downRow.accounts_total,
        active: downRow.accounts_active,
        locked: downRow.accounts_locked,
        provisioning: downRow.accounts_provisioning,
        hash: downRow.accounts_hash,
      },
      workerAccountEntryLinks: {
        total: downRow.links_total,
        verified: downRow.links_verified,
        eventsTotal: downRow.account_events_total,
        hash: downRow.links_hash,
      },
      workerAttendanceEvents: {
        total: downRow.attendance_total,
        distinctEntries: downRow.attendance_distinct_entries,
        hash: downRow.attendance_hash,
      },
      salaryAdvanceRequests: {
        total: downRow.salary_adv_total,
        sumVnd: downRow.salary_adv_sum_vnd,
        distinctEntries: downRow.salary_adv_distinct_entries,
        hash: downRow.salary_adv_hash,
      },
      documents: {
        versionsTotal: downRow.doc_versions_total,
        byType: {
          CCCD_FRONT: downRow.doc_cccd_front,
          CCCD_BACK: downRow.doc_cccd_back,
          WORKER_PORTRAIT: downRow.doc_portrait,
          EMPLOYMENT_CONTRACT: downRow.doc_contract,
        },
        currentDocsTotal: downRow.current_docs_total,
        cccdReconciliationsTotal: downRow.cccd_reconciliations_total,
      },
      employmentStatusEvents: {
        total: downRow.status_events_total,
        distinctEntries: downRow.status_events_distinct_entries,
        hash: downRow.status_events_hash,
      },
    },
    historyAndPerms,
    recruitment: {
      periods: targetPeriods,
      sqlByPeriodAndChannel,
      sqlTotalsByChannel,
      scopedFactsByPeriod,
      reportingOverviewByPeriod,
      partnerVendorSummary,
    },
    triggers,
  };
}

/**
 * Compares two reconciliation snapshots and returns `{ ok, diffs }`.
 * When `mode === 'after_apply'`, checks all invariant dimensions (episodes, status,
 * immutable entry fingerprint, downstream, history/perms, recruitment counts, triggers).
 * When `mode === 'exact_rollback'`, additionally asserts full identity state parity (`POST_ROLLBACK === BEFORE`).
 */
export function compareReconciliationSnapshots(before, after, mode = "after_apply") {
  const diffs = [];
  const eq = (label, a, b) => {
    const ja = JSON.stringify(a);
    const jb = JSON.stringify(b);
    if (ja !== jb) {
      diffs.push(`${label}: expected ${ja}, got ${jb}`);
    }
  };

  // Episodes & immutable fields (ZERO drift allowed)
  eq("episodes.total", before.episodes.total, after.episodes.total);
  eq("episodes.byLifecycle", before.episodes.byLifecycle, after.episodes.byLifecycle);
  eq("episodes.activeByEmploymentStatus", before.episodes.activeByEmploymentStatus, after.episodes.activeByEmploymentStatus);
  eq("episodes.byIntakeConfirmation", before.episodes.byIntakeConfirmation, after.episodes.byIntakeConfirmation);
  eq("episodes.immutableFingerprintSha256", before.episodes.immutableFingerprintSha256, after.episodes.immutableFingerprintSha256);

  // Legacy hrp- resolution MUST stay 100% with 0 mismatches
  eq("legacyCodeResolution.totalCodes", before.legacyCodeResolution.totalCodes, after.legacyCodeResolution.totalCodes);
  eq("legacyCodeResolution.resolvedFound", after.legacyCodeResolution.totalCodes, after.legacyCodeResolution.resolvedFound);
  eq("legacyCodeResolution.unresolved", 0, after.legacyCodeResolution.unresolved);
  eq("legacyCodeResolution.mismatchedTargets", 0, after.legacyCodeResolution.mismatchedTargets);
  eq("legacyCodeResolution.nldResolvedFound", after.legacyCodeResolution.nldTotal, after.legacyCodeResolution.nldResolvedFound);

  // Downstream operational tables (100% untouched)
  eq("downstream", before.downstream, after.downstream);

  // Edit history & permission boundaries (100% preserved)
  eq("historyAndPerms.entryRevisionsTotal", before.historyAndPerms.entryRevisionsTotal, after.historyAndPerms.entryRevisionsTotal);
  eq("historyAndPerms.entryRevisionSnapshotsTotal", before.historyAndPerms.entryRevisionSnapshotsTotal, after.historyAndPerms.entryRevisionSnapshotsTotal);
  eq("historyAndPerms.workerEditHistorySearchCount", before.historyAndPerms.workerEditHistorySearchCount, after.historyAndPerms.workerEditHistorySearchCount);
  eq("historyAndPerms.workerEditHistoryRevisionIds", before.historyAndPerms.workerEditHistoryRevisionIds, after.historyAndPerms.workerEditHistoryRevisionIds);
  eq("historyAndPerms.nonAdminDeniedHistory", before.historyAndPerms.nonAdminDeniedHistory, after.historyAndPerms.nonAdminDeniedHistory);
  eq("historyAndPerms.nonAdminDeniedHolds", before.historyAndPerms.nonAdminDeniedHolds, after.historyAndPerms.nonAdminDeniedHolds);
  if (before.historyAndPerms.nonAdminDeniedHistory !== null) {
    eq("historyAndPerms.nonAdminDeniedHistory.beforeEnforced", true, before.historyAndPerms.nonAdminDeniedHistory);
    eq("historyAndPerms.nonAdminDeniedHistory.afterEnforced", true, after.historyAndPerms.nonAdminDeniedHistory);
  }
  if (before.historyAndPerms.nonAdminDeniedHolds !== null) {
    eq("historyAndPerms.nonAdminDeniedHolds.beforeEnforced", true, before.historyAndPerms.nonAdminDeniedHolds);
    eq("historyAndPerms.nonAdminDeniedHolds.afterEnforced", true, after.historyAndPerms.nonAdminDeniedHolds);
  }

  // Recruitment counts by source & period across SQL + 3 live RPCs (ZERO drift!)
  eq("recruitment.sqlByPeriodAndChannel", before.recruitment.sqlByPeriodAndChannel, after.recruitment.sqlByPeriodAndChannel);
  eq("recruitment.sqlTotalsByChannel", before.recruitment.sqlTotalsByChannel, after.recruitment.sqlTotalsByChannel);
  eq("recruitment.scopedFactsByPeriod", before.recruitment.scopedFactsByPeriod, after.recruitment.scopedFactsByPeriod);
  eq("recruitment.reportingOverviewByPeriod", before.recruitment.reportingOverviewByPeriod, after.recruitment.reportingOverviewByPeriod);
  eq("recruitment.partnerVendorSummary", before.recruitment.partnerVendorSummary, after.recruitment.partnerVendorSummary);

  // Zero spurious transfer notifications & pre-existing profile intact & all triggers enabled
  eq("identity.transferNotifications", before.identity.transferNotifications, after.identity.transferNotifications);
  eq("identity.preExistingProfileIntact", before.identity.preExistingProfileIntact, after.identity.preExistingProfileIntact);
  for (const trg of MONITORED_TRIGGERS) {
    eq(`triggers.${trg.name}`, "O", after.triggers[trg.name]);
  }

  if (mode === "exact_rollback") {
    eq("episodes.mapped", before.episodes.mapped, after.episodes.mapped);
    eq("episodes.unmapped", before.episodes.unmapped, after.episodes.unmapped);
    eq("identity", before.identity, after.identity);
    eq("historyAndPerms.profileEditHistoryCount", before.historyAndPerms.profileEditHistoryCount, after.historyAndPerms.profileEditHistoryCount);
    eq("legacyCodeResolution.resolvedViaAlias", before.legacyCodeResolution.resolvedViaAlias, after.legacyCodeResolution.resolvedViaAlias);
    eq("legacyCodeResolution.resolvedUnmapped", before.legacyCodeResolution.resolvedUnmapped, after.legacyCodeResolution.resolvedUnmapped);
  }

  return { ok: diffs.length === 0, diffs };
}

/**
 * Executes transactional, idempotent Phase 6 worker-identity backfill:
 * - Creates canonical `worker_profiles` (`PROVISIONAL_SINGLE_CCCD12` & `PROVISIONAL_CLUSTER_CLEAN`)
 * - Links `direct_entries.worker_id` preserving `version`, `updated_at`, `intake_confirmation_status`, and all fields
 * - Registers `LEGACY_ENTRY_CODE` aliases in `worker_code_aliases`
 * - Quarantines `REVIEW_IDENTITY_CONFLICT` and `REVIEW_MISSING_DOB` clusters into OPEN `worker_identity_review_holds`
 * - Records full run manifest in `worker_identity_backfill_runs` for deterministic rollback & audit
 */
export async function applyWorkerIdentityBackfill(client, options = {}) {
  const { runLabel = "phase6-backfill", actorUserId = null, dryRunSummary = {} } = options;

  await ensureBackfillRunsTable(client);

  await client.query("begin; set local statement_timeout = '120s'");
  try {
    // Serialize counter & concurrent backfill invocations
    await client.query(
      "insert into public.worker_code_counters (counter_key, last_value) values ('NLD', 0) on conflict do nothing",
    );
    const { rows: [ctrRow] } = await client.query(
      "select last_value::bigint as last_value from public.worker_code_counters where counter_key = 'NLD' for update",
    );
    const counterBefore = Number(ctrRow.last_value);

    const { rows: [runInsert] } = await client.query(
      `insert into public.worker_identity_backfill_runs (
         run_label, status, actor_user_id, counter_before, dry_run_summary
       ) values ($1, 'RUNNING', $2::uuid, $3::bigint, $4::jsonb)
       returning run_id::text`,
      [runLabel, actorUserId, counterBefore, JSON.stringify(dryRunSummary)],
    );
    const runId = runInsert.run_id;

    // Fetch active submitted direct_entries using exact Phase 1 SQL normalization functions
    const { rows: entries } = await client.query(`
      select
        e.entry_id::text as entry_id,
        e.employee_code,
        e.project_id,
        to_char(e.first_work_date, 'YYYY-MM-DD') as first_work_date,
        e.worker_id::text as existing_worker_id,
        e.worker_details,
        ${legacyWorkerDateSql(`case when e.worker_details->'date_of_birth'->>'state' = 'provided'
          then e.worker_details->'date_of_birth'->>'value' end`)} as dob_norm,
        ${legacyWorkerDateSql(`case when e.worker_details->'national_id_issued_at'->>'state' = 'provided'
          then e.worker_details->'national_id_issued_at'->>'value' end`)} as id_issued_at_norm,
        public.worker_identity_normalize_cccd_12(
          case
            when e.worker_details->'national_id'->>'state' = 'provided'
              then e.worker_details->'national_id'->>'value'
            else null
          end
        ) as cccd_12,
        public.worker_identity_normalize_name(
          coalesce(e.worker_details->>'display_name', '')
        ) as name_norm,
        (pg_catalog.length(pg_catalog.btrim(coalesce(e.worker_details->>'display_name', ''))) > 0) as has_display_name,
        coalesce(r.status in ('MATCHED_INITIAL', 'RESOLVED_FROM_QR', 'RESOLVED_EDITED_CCCD'), false) as has_qr_reconciliation,
        not (coalesce(doc_flags.has_front, false) and coalesce(doc_flags.has_back, false)) as missing_identity_docs
      from public.direct_entries e
      join public.direct_entry_submissions s on s.submission_id = e.submission_id
      left join public.direct_entry_cccd_reconciliations r on r.entry_id = e.entry_id
      left join lateral (
        select
          bool_or(cd.document_type = 'CCCD_FRONT') as has_front,
          bool_or(cd.document_type = 'CCCD_BACK') as has_back
        from public.direct_entry_current_documents cd
        where cd.candidate_id = e.candidate_id
          and cd.document_type in ('CCCD_FRONT', 'CCCD_BACK')
      ) doc_flags on true
      where s.state = 'SUBMITTED'
        and e.deleted_at is null
        and e.voided_at is null
      order by e.first_work_date asc, e.employee_code asc, e.entry_id asc
    `);

    const cccdGroups = new Map();
    let skippedLegacyOrMissing = 0;

    for (const row of entries) {
      if (!row.cccd_12) {
        skippedLegacyOrMissing += 1;
        continue;
      }
      const list = cccdGroups.get(row.cccd_12) ?? [];
      list.push(row);
      cccdGroups.set(row.cccd_12, list);
    }

    const sortedCccds = [...cccdGroups.keys()].sort();

    const createdWorkerIds = [];
    const createdAliasCodes = [];
    const createdHoldIds = [];
    const linkedEntryIds = [];
    const entryLinksToApply = [];
    const aliasInsertsToApply = [];

    const stats = {
      provisionalSingleProfilesCreated: 0,
      provisionalClusterProfilesCreated: 0,
      reusedExistingProfiles: 0,
      quarantinedConflictHoldsCreated: 0,
      quarantinedMissingDobHoldsCreated: 0,
      existingHoldsSkipped: 0,
      skippedLegacyOrMissingEntries: skippedLegacyOrMissing,
    };

    for (const cccd of sortedCccds) {
      const groupRows = cccdGroups.get(cccd);
      groupRows.sort((a, b) => a.entry_id.localeCompare(b.entry_id));

      // Classify multi-episode CCCD clusters using identical rules to Phase 1 dry-run
      let holdReason = null;
      if (groupRows.length >= 2) {
        const distinctNames = new Set(groupRows.map((r) => r.name_norm));
        const hasBlankName = groupRows.some((r) => !r.has_display_name);
        const dobs = groupRows.map((row) => row.dob_norm);
        const nonNullDobs = new Set(dobs.filter(Boolean));
        const missingDobCount = dobs.filter((d) => !d).length;

        if (distinctNames.size > 1 || (hasBlankName && groupRows.some((r) => r.has_display_name))) {
          holdReason = "LEGACY_IDENTITY_CONFLICT";
        } else if (nonNullDobs.size > 1) {
          holdReason = "LEGACY_IDENTITY_CONFLICT";
        } else if (missingDobCount > 0) {
          holdReason = "LEGACY_MISSING_DOB";
        }
      }

      // Check existing active unmerged profile & existing OPEN non-transfer hold
      const { rows: [existingProfile] } = await client.query(
        `select worker_id::text, worker_code
           from public.worker_profiles
          where national_id_normalized = $1
            and national_id_kind = 'CCCD_12'
            and merged_into_worker_id is null
          limit 1`,
        [cccd],
      );
      const { rows: [existingHold] } = await client.query(
        `select hold_id::text
           from public.worker_identity_review_holds
          where national_id_normalized = $1
            and hold_status = 'OPEN'
            and hold_reason <> 'AMBIGUOUS_MULTI_SOURCE_TRANSFER'
          limit 1`,
        [cccd],
      );

      if (holdReason) {
        if (existingHold || existingProfile) {
          stats.existingHoldsSkipped += 1;
          continue;
        }
        const { rows: [newHold] } = await client.query(
          `insert into public.worker_identity_review_holds (
             national_id_normalized, hold_status, hold_reason, source_entry_ids
           ) values ($1, 'OPEN', $2, $3::uuid[])
           returning hold_id::text`,
          [cccd, holdReason, groupRows.map((r) => r.entry_id)],
        );
        createdHoldIds.push(newHold.hold_id);
        if (holdReason === "LEGACY_IDENTITY_CONFLICT") stats.quarantinedConflictHoldsCreated += 1;
        else stats.quarantinedMissingDobHoldsCreated += 1;
        continue;
      }

      // Skip clean candidate if an OPEN hold was already manually placed on this CCCD
      if (existingHold) {
        stats.existingHoldsSkipped += 1;
        continue;
      }

      let workerId = existingProfile?.worker_id ?? null;
      if (workerId) {
        stats.reusedExistingProfiles += 1;
      } else {
        // Pick canonical attributes deterministically (prefer QR-confirmed, latest first_work_date, then entry_id)
        const ranked = [...groupRows].sort((a, b) => {
          if (a.has_qr_reconciliation !== b.has_qr_reconciliation) {
            return a.has_qr_reconciliation ? -1 : 1;
          }
          if (a.first_work_date !== b.first_work_date) {
            return b.first_work_date.localeCompare(a.first_work_date);
          }
          return a.entry_id.localeCompare(b.entry_id);
        });
        const best = ranked[0];
        const anyVerified = groupRows.some((r) => r.has_qr_reconciliation && !r.missing_identity_docs);
        const pickField = (key) => {
          for (const r of ranked) {
            const v = extractProvidedField(r.worker_details, key);
            if (v) return v;
          }
          return null;
        };
        const displayName = (best.worker_details?.display_name ?? "").trim();
        if (!displayName) {
          // Blank display_name cannot create a canonical worker_profiles row (CHECK length >= 1).
          stats.skippedLegacyOrMissingEntries += groupRows.length;
          continue;
        }
        const dob = ranked.find((row) => row.dob_norm)?.dob_norm ?? null;
        const gender = pickField("gender");
        const phone = pickField("phone");
        const address = pickField("address");
        const issuedAt = ranked.find((row) => row.id_issued_at_norm)?.id_issued_at_norm ?? null;
        const issuedPlace = pickField("national_id_issued_place");

        const { rows: [created] } = await client.query(
          `select public.worker_identity_create_profile_guarded(
             p_identity_status => $1,
             p_display_name => $2,
             p_national_id => $3,
             p_national_id_kind => 'CCCD_12',
             p_date_of_birth => $4::date,
             p_gender => $5,
             p_phone => $6,
             p_address => $7,
             p_national_id_issued_at => $8::date,
             p_national_id_issued_place => $9,
             p_profile_candidate_id => null,
             p_actor_user_id => $10::uuid,
             p_source_flow => 'BACKFILL_APPLY',
             p_reason_id => null,
             p_reason_note => $11
           ) as profile`,
          [
            anyVerified ? "VERIFIED" : "PENDING_VERIFICATION",
            displayName,
            cccd,
            dob,
            gender,
            phone,
            address,
            issuedAt,
            issuedPlace,
            actorUserId,
            `Phase 6 backfill apply (${runLabel}, run_id=${runId})`,
          ],
        );
        workerId = created.profile.worker_id;
        createdWorkerIds.push(workerId);
        if (groupRows.length === 1) stats.provisionalSingleProfilesCreated += 1;
        else stats.provisionalClusterProfilesCreated += 1;
      }

      for (const ep of groupRows) {
        if (!ep.existing_worker_id) {
          entryLinksToApply.push({ entryId: ep.entry_id, workerId });
        }
        const aliasCode = ep.employee_code.trim().toLowerCase();
        aliasInsertsToApply.push({ aliasCode, workerId, entryId: ep.entry_id });
      }
    }

    // Link historical direct_entries.worker_id WITHOUT triggering retroactive transfer evaluation
    // (direct_entry_version_guard remains active under app.worker_identity_linking='true', ensuring
    // version, updated_at, intake_confirmation_status, employee_code, and worker_details stay 100% untouched).
    if (entryLinksToApply.length > 0) {
      await client.query("set local app.worker_identity_linking = 'true'");
      await client.query(
        "alter table public.direct_entries disable trigger worker_identity_direct_entry_transfer_trg",
      );
      try {
        for (const link of entryLinksToApply) {
          const { rowCount } = await client.query(
            `update public.direct_entries
                set worker_id = $1::uuid
              where entry_id = $2::uuid
                and worker_id is null`,
            [link.workerId, link.entryId],
          );
          if (rowCount === 1) {
            linkedEntryIds.push(link.entryId);
          }
        }
      } finally {
        await client.query(
          "alter table public.direct_entries enable trigger worker_identity_direct_entry_transfer_trg",
        );
        await client.query("set local app.worker_identity_linking = ''");
      }
    }

    for (const a of aliasInsertsToApply) {
      const { rowCount } = await client.query(
        `insert into public.worker_code_aliases (
           alias_code, alias_kind, worker_id, entry_id, is_active
         ) values ($1, 'LEGACY_ENTRY_CODE', $2::uuid, $3::uuid, true)
         on conflict (alias_code) do nothing`,
        [a.aliasCode, a.workerId, a.entryId],
      );
      if (rowCount === 1) {
        createdAliasCodes.push(a.aliasCode);
      }
    }

    const { rows: [ctrAfterRow] } = await client.query(
      "select last_value::bigint as last_value from public.worker_code_counters where counter_key = 'NLD'",
    );
    const counterAfter = Number(ctrAfterRow.last_value);

    const applySummary = {
      ...stats,
      createdProfiles: createdWorkerIds.length,
      createdAliases: createdAliasCodes.length,
      createdHolds: createdHoldIds.length,
      linkedEntries: linkedEntryIds.length,
      counterBefore,
      counterAfter,
    };

    await client.query(
      `update public.worker_identity_backfill_runs
          set status = 'APPLIED',
              counter_after = $2::bigint,
              created_worker_ids = $3::uuid[],
              created_alias_codes = $4::text[],
              created_hold_ids = $5::uuid[],
              linked_entry_ids = $6::uuid[],
              apply_summary = $7::jsonb,
              completed_at = now()
        where run_id = $1::uuid`,
      [
        runId,
        counterAfter,
        createdWorkerIds,
        createdAliasCodes,
        createdHoldIds,
        linkedEntryIds,
        JSON.stringify(applySummary),
      ],
    );

    await client.query("commit");
    return { runId, runLabel, status: "APPLIED", ...applySummary };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

/**
 * Safely rolls back a specific APPLIED backfill run inside a single atomic transaction:
 * - Fails closed if any backfilled profile received post-backfill live mutations or external links
 * - Unlinks ONLY `linked_entry_ids` (preserving `version`, `updated_at`, and all entry fields)
 * - Removes ONLY `created_alias_codes`, `created_hold_ids`, and `created_worker_ids` (+ their `BACKFILL_APPLY` revisions)
 * - Preserves pre-existing `worker_profiles`, all `direct_entries`, `worker_accounts`, attendance, salary advances, and documents 100% untouched
 * - Rewinds `worker_code_counters` ONLY when zero concurrent `NLD-` allocations occurred after `counter_after`
 */
export async function rollbackWorkerIdentityBackfill(client, runId) {
  await client.query("begin; set local statement_timeout = '120s'");
  try {
    const { rows: [run] } = await client.query(
      "select * from public.worker_identity_backfill_runs where run_id = $1::uuid for update",
      [runId],
    );
    if (!run) {
      throw new Error(`BACKFILL_RUN_NOT_FOUND: ${runId}`);
    }
    if (run.status !== "APPLIED") {
      throw new Error(`BACKFILL_RUN_NOT_APPLIED: status=${run.status}`);
    }

    const createdWorkerIds = run.created_worker_ids ?? [];
    const createdAliasCodes = run.created_alias_codes ?? [];
    const createdHoldIds = run.created_hold_ids ?? [];
    const linkedEntryIds = run.linked_entry_ids ?? [];

    // Fail-closed safety barrier: abort if any backfilled profile received post-backfill edits/merges/external entries
    if (createdWorkerIds.length > 0) {
      const { rows: [safety] } = await client.query(
        `select
           (select count(*)::int from public.worker_profiles
             where worker_id = any($1::uuid[])
               and (version > 1 or merged_into_worker_id is not null)) as mutated_profiles,
           (select count(*)::int from public.direct_entries
             where worker_id = any($1::uuid[])
               and not (entry_id = any($2::uuid[]))) as external_entries,
           (select count(*)::int from public.worker_identity_transfer_notifications
             where worker_id = any($1::uuid[])) as transfer_notifs`,
        [createdWorkerIds, linkedEntryIds],
      );
      if (safety.mutated_profiles > 0 || safety.external_entries > 0 || safety.transfer_notifs > 0) {
        throw new Error(
          `BACKFILL_ROLLBACK_BLOCKED_POST_APPLY_MUTATIONS: ${JSON.stringify(safety)}`,
        );
      }
    }

    let unlinkedEntries = 0;
    if (linkedEntryIds.length > 0) {
      // Scoped disable inside atomic txn so version & updated_at return byte-for-byte to BEFORE
      await client.query(
        "alter table public.direct_entries disable trigger direct_entry_version_guard",
      );
      await client.query(
        "alter table public.direct_entries disable trigger worker_identity_direct_entry_transfer_trg",
      );
      try {
        const res = await client.query(
          `update public.direct_entries
              set worker_id = null
            where entry_id = any($1::uuid[])
              and worker_id is not null`,
          [linkedEntryIds],
        );
        unlinkedEntries = res.rowCount ?? 0;
      } finally {
        await client.query(
          "alter table public.direct_entries enable trigger worker_identity_direct_entry_transfer_trg",
        );
        await client.query(
          "alter table public.direct_entries enable trigger direct_entry_version_guard",
        );
      }
    }

    let deletedAliases = 0;
    if (createdAliasCodes.length > 0) {
      const res = await client.query(
        "delete from public.worker_code_aliases where alias_code = any($1::text[])",
        [createdAliasCodes],
      );
      deletedAliases = res.rowCount ?? 0;
    }

    let deletedHolds = 0;
    if (createdHoldIds.length > 0) {
      const res = await client.query(
        "delete from public.worker_identity_review_holds where hold_id = any($1::uuid[]) and hold_status = 'OPEN'",
        [createdHoldIds],
      );
      deletedHolds = res.rowCount ?? 0;
    }

    let deletedRevisions = 0;
    let deletedProfiles = 0;
    if (createdWorkerIds.length > 0) {
      await client.query(
        "alter table public.worker_profile_revisions disable trigger worker_profile_revisions_immutable",
      );
      try {
        const revRes = await client.query(
          `delete from public.worker_profile_revisions
            where worker_id = any($1::uuid[])
              and source_flow = 'BACKFILL_APPLY'`,
          [createdWorkerIds],
        );
        deletedRevisions = revRes.rowCount ?? 0;
      } finally {
        await client.query(
          "alter table public.worker_profile_revisions enable trigger worker_profile_revisions_immutable",
        );
      }

      const profRes = await client.query(
        "delete from public.worker_profiles where worker_id = any($1::uuid[])",
        [createdWorkerIds],
      );
      deletedProfiles = profRes.rowCount ?? 0;
    }

    // Rewind NLD counter ONLY if no concurrent codes were allocated since this run finished
    const { rowCount: rewoundCount } = await client.query(
      `update public.worker_code_counters
          set last_value = greatest(
                $1::bigint,
                coalesce((
                  select max(substring(worker_code from '^NLD-([0-9]+)$')::bigint)
                    from public.worker_profiles
                ), 0)
              )
        where counter_key = 'NLD'
          and last_value = $2::bigint`,
      [run.counter_before, run.counter_after],
    );

    const { rows: [ctrNow] } = await client.query(
      "select last_value::bigint as last_value from public.worker_code_counters where counter_key = 'NLD'",
    );

    const rollbackSummary = {
      unlinkedEntries,
      deletedAliases,
      deletedHolds,
      deletedRevisions,
      deletedProfiles,
      counterRewound: rewoundCount === 1,
      counterAfterRollback: Number(ctrNow.last_value),
    };

    await client.query(
      `update public.worker_identity_backfill_runs
          set status = 'ROLLED_BACK',
              rolled_back_at = now(),
              rollback_summary = $2::jsonb
        where run_id = $1::uuid`,
      [runId, JSON.stringify(rollbackSummary)],
    );

    await client.query("commit");
    return { runId, status: "ROLLED_BACK", ...rollbackSummary };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

function collectAuditDiffs(auditsList, prefixes) {
  const matched = [];
  for (const { label, audit } of auditsList) {
    for (const diff of audit.diffs) {
      if (prefixes.some((p) => diff === p || diff.startsWith(`${p}.`) || diff.startsWith(`${p}:`))) {
        matched.push(`${label}: ${diff}`);
      }
    }
  }
  return matched;
}

function buildRehearsalCoverage({
  stage1DryRun,
  snapshots,
  runs,
  audits,
  actors,
  periods,
  skipPartnerCheck,
}) {
  const { before, afterRun1, afterRun2 } = snapshots;
  const s = stage1DryRun.summary;
  const allAudits = [
    { label: "auditRun1", audit: audits.auditRun1 },
    { label: "auditRun2", audit: audits.auditRun2 },
    { label: "auditRollback", audit: audits.auditRollback },
    { label: "auditRun3", audit: audits.auditRun3 },
  ];

  // 1. dryRun
  const dryRunFailures = [];
  if (!stage1DryRun.readOnlyVerified) dryRunFailures.push("readOnlyVerified !== true");
  if (stage1DryRun.transactionIsolation !== "REPEATABLE READ READ ONLY") {
    dryRunFailures.push(`unexpected transactionIsolation=${stage1DryRun.transactionIsolation}`);
  }
  for (const [k, ok] of Object.entries(audits.dryRunProjectionParity)) {
    if (!ok) dryRunFailures.push(`dryRunProjectionParity.${k} === false`);
  }

  // 2. identityAndEpisodes
  const identityFailures = collectAuditDiffs(allAudits, ["episodes", "identity", "triggers"]);

  // 3. legacyCodeResolution
  const legacyFailures = collectAuditDiffs(allAudits, ["legacyCodeResolution"]);

  // 4. linkedSubsystems
  const linkedFailures = collectAuditDiffs(allAudits, ["downstream"]);

  // 5. editHistoryAndPermissions
  const historyMissing = [];
  if (!actors?.admin) historyMissing.push("--admin-app-user-id <uuid>");
  if (!actors?.viewer) historyMissing.push("--non-admin-app-user-id <uuid>");
  const historyFailures = collectAuditDiffs(allAudits, ["historyAndPerms"]);
  const historyStatus =
    historyFailures.length > 0
      ? "FAILED"
      : historyMissing.length > 0
        ? "SKIPPED_MISSING_INPUT"
        : "PASSED";

  // 6. reportingSqlBaseline
  const sqlBaselineFailures = collectAuditDiffs(allAudits, [
    "recruitment.sqlByPeriodAndChannel",
    "recruitment.sqlTotalsByChannel",
  ]);

  // 7. reportingScopedFactsAndOverview
  const scopedMissing = [];
  if (!actors?.admin) scopedMissing.push("--admin-app-user-id <uuid>");
  if (periods.length === 0) scopedMissing.push("--periods <YYYY-MM,...> (or --auto-periods)");
  const scopedPeriodsCheckedCount =
    actors?.admin && periods.length > 0
      ? Object.keys(before.recruitment.scopedFactsByPeriod).length
      : 0;
  const scopedFailures = collectAuditDiffs(allAudits, [
    "recruitment.scopedFactsByPeriod",
    "recruitment.reportingOverviewByPeriod",
  ]);
  const scopedStatus =
    scopedFailures.length > 0
      ? "FAILED"
      : scopedMissing.length > 0 || scopedPeriodsCheckedCount === 0
        ? "SKIPPED_MISSING_INPUT"
        : "PASSED";

  // 8. partnerVendorSummary
  let partnerGroup;
  if (skipPartnerCheck) {
    partnerGroup = {
      status: "SKIPPED_EXPLICIT",
      periodsCheckedCount: 0,
      periodKeys: [],
      vendorId: null,
      totalWorkers: null,
      missingInputs: [],
      failureReasons: [],
      note: "Explicitly opted out via --skip-partner-check",
    };
  } else {
    const partnerMissing = [];
    if (!actors?.partner) partnerMissing.push("--partner-app-user-id <uuid> (or --skip-partner-check)");
    if (periods.length === 0) partnerMissing.push("--periods <YYYY-MM,...> (or --auto-periods)");
    const partnerPeriodsCheckedCount =
      actors?.partner && periods.length > 0 && before.recruitment.partnerVendorSummary !== null
        ? periods.length
        : 0;
    const partnerFailures = collectAuditDiffs(allAudits, ["recruitment.partnerVendorSummary"]);
    const partnerStatus =
      partnerFailures.length > 0
        ? "FAILED"
        : partnerMissing.length > 0 || partnerPeriodsCheckedCount === 0
          ? "SKIPPED_MISSING_INPUT"
          : "PASSED";
    partnerGroup = {
      status: partnerStatus,
      periodsCheckedCount: partnerPeriodsCheckedCount,
      periodKeys: partnerPeriodsCheckedCount > 0 ? periods.map((p) => p.key) : [],
      vendorId: before.recruitment.partnerVendorSummary?.vendorId ?? null,
      totalWorkers: before.recruitment.partnerVendorSummary?.totalWorkers ?? null,
      missingInputs: partnerMissing,
      failureReasons: partnerFailures,
    };
  }

  // 9. idempotencyAndRollback
  const idempFailures = [];
  if (!audits.idempotencyZeroDelta) idempFailures.push("Run #2 produced non-zero backfill delta");
  if (runs.rollback1.status !== "ROLLED_BACK") idempFailures.push(`rollback1 status=${runs.rollback1.status}`);
  if (!audits.auditRollback.ok) {
    idempFailures.push(...audits.auditRollback.diffs.map((d) => `rollback: ${d}`));
  }
  if (!audits.run3MatchesRun1) idempFailures.push("Run #3 counts/counter did not match Run #1");
  if (
    JSON.stringify(afterRun2.identity) !== JSON.stringify(afterRun1.identity) ||
    JSON.stringify(afterRun2.episodes) !== JSON.stringify(afterRun1.episodes)
  ) {
    idempFailures.push("Run #2 mutated identity or episodes snapshot");
  }

  const coverage = {
    dryRun: {
      status: dryRunFailures.length === 0 ? "PASSED" : "FAILED",
      totalRows: s.totalRows,
      activeSubmitted: s.activeSubmitted,
      projectedProfiles: s.projected.projected_root_profiles,
      projectedAliases: s.projected.projected_aliases,
      projectedHolds: s.projected.pending_review_holds,
      missingInputs: [],
      failureReasons: dryRunFailures,
    },
    identityAndEpisodes: {
      status: identityFailures.length === 0 ? "PASSED" : "FAILED",
      totalEpisodes: before.episodes.total,
      activeSubmitted: before.episodes.byLifecycle.activeSubmitted,
      mappedAfterRun1: afterRun1.episodes.mapped,
      triggersMonitored: MONITORED_TRIGGERS.length,
      missingInputs: [],
      failureReasons: identityFailures,
    },
    legacyCodeResolution: {
      status: legacyFailures.length === 0 ? "PASSED" : "FAILED",
      totalLegacyCodes: afterRun1.legacyCodeResolution.totalCodes,
      resolvedPercent: afterRun1.legacyCodeResolution.resolvedPercent,
      nldTotal: afterRun1.legacyCodeResolution.nldTotal,
      nldResolvedFound: afterRun1.legacyCodeResolution.nldResolvedFound,
      missingInputs: [],
      failureReasons: legacyFailures,
    },
    linkedSubsystems: {
      status: linkedFailures.length === 0 ? "PASSED" : "FAILED",
      workerAccounts: before.downstream.workerAccounts.total,
      workerAccountLinks: before.downstream.workerAccountEntryLinks.total,
      attendanceEvents: before.downstream.workerAttendanceEvents.total,
      salaryAdvanceRequests: before.downstream.salaryAdvanceRequests.total,
      documentVersions: before.downstream.documents.versionsTotal,
      employmentStatusEvents: before.downstream.employmentStatusEvents.total,
      missingInputs: [],
      failureReasons: linkedFailures,
    },
    editHistoryAndPermissions: {
      status: historyStatus,
      adminRpcChecked: Boolean(actors?.admin),
      nonAdminDenialChecked: Boolean(actors?.viewer),
      entryRevisionsTotal: before.historyAndPerms.entryRevisionsTotal,
      historySearchCount: before.historyAndPerms.workerEditHistorySearchCount,
      profileHistoryAfterRun1: afterRun1.historyAndPerms.profileEditHistoryCount,
      nonAdminDeniedHistory: afterRun1.historyAndPerms.nonAdminDeniedHistory,
      nonAdminDeniedHolds: afterRun1.historyAndPerms.nonAdminDeniedHolds,
      missingInputs: historyMissing,
      failureReasons: historyFailures,
    },
    reportingSqlBaseline: {
      status: sqlBaselineFailures.length === 0 ? "PASSED" : "FAILED",
      periodsObservedCount: Object.keys(before.recruitment.sqlByPeriodAndChannel).length,
      totalsByChannel: before.recruitment.sqlTotalsByChannel,
      missingInputs: [],
      failureReasons: sqlBaselineFailures,
    },
    reportingScopedFactsAndOverview: {
      status: scopedStatus,
      periodsCheckedCount: scopedPeriodsCheckedCount,
      periodKeys: scopedPeriodsCheckedCount > 0 ? periods.map((p) => p.key) : [],
      androidInvariantsVerified: scopedStatus === "PASSED",
      missingInputs: scopedMissing,
      failureReasons: scopedFailures,
    },
    partnerVendorSummary: partnerGroup,
    idempotencyAndRollback: {
      status: idempFailures.length === 0 ? "PASSED" : "FAILED",
      run2ZeroDelta: audits.idempotencyZeroDelta,
      rollbackExactMatch: audits.auditRollback.ok,
      run3MatchesRun1: audits.run3MatchesRun1,
      missingInputs: [],
      failureReasons: idempFailures,
    },
  };

  const skippedGroups = Object.entries(coverage)
    .filter(([, g]) => g.status === "SKIPPED_MISSING_INPUT")
    .map(([name]) => name);
  const explicitlySkippedGroups = Object.entries(coverage)
    .filter(([, g]) => g.status === "SKIPPED_EXPLICIT")
    .map(([name]) => name);
  const failedGroups = Object.entries(coverage)
    .filter(([, g]) => g.status === "FAILED")
    .map(([name]) => name);

  const executedChecksPassed =
    failedGroups.length === 0 &&
    audits.auditRun1.ok &&
    audits.auditRun2.ok &&
    audits.idempotencyZeroDelta &&
    Object.values(audits.dryRunProjectionParity).every(Boolean) &&
    audits.auditRollback.ok &&
    audits.auditRun3.ok &&
    audits.run3MatchesRun1;
  const fullCoverage = skippedGroups.length === 0;
  const allPassed = executedChecksPassed && fullCoverage;
  const verdict = allPassed ? "FULL_PASS" : !executedChecksPassed ? "FAILED" : "PARTIAL_INCOMPLETE";

  return {
    coverage,
    skippedGroups,
    explicitlySkippedGroups,
    failedGroups,
    executedChecksPassed,
    fullCoverage,
    allPassed,
    verdict,
  };
}

/**
 * Executes the complete 5-stage Phase 6.1 rehearsal against an open `pg.Client`
 * (or boots + tears down an isolated ephemeral PG18 `LC_COLLATE='C'` cluster when `ephemeral: true`).
 */
export async function runPhase6Rehearsal(options = {}) {
  const { ephemeral = true, databaseUrl = null, skipPartnerCheck = false } = options;

  let cluster = null;
  let client = options.client ?? null;
  let ownClient = false;

  try {
    let environment;
    let fixture = null;

    if (ephemeral && !client) {
      cluster = await bootEphemeralPg18Cluster();
      client = cluster.client;
      fixture = await seedPhase6RehearsalFixture(client);
      environment = {
        mode: "ephemeral-pg18-synthetic",
        locale: cluster.locale,
        migrationsApplied: cluster.migrationsCount,
        liveDatabasesTouched: false,
        liveWebhookTouched: false,
      };
    } else {
      if (!client) {
        if (!databaseUrl) {
          throw new Error("Either --ephemeral or --database-url is required.");
        }
        client = new Client({
          connectionString: databaseUrl,
          ssl: resolveSslForUrl(databaseUrl),
          application_name: "worker_identity_phase6_rehearsal",
        });
        await client.connect();
        ownClient = true;
      }
      const { rows: [loc] } = await client.query(
        "select datcollate as collate_val, datctype as ctype_val from pg_catalog.pg_database where datname = current_database()",
      );
      environment = {
        mode: options.environmentMode ?? "isolated-database-copy",
        locale: { collate: loc.collate_val, ctype: loc.ctype_val },
        migrationsApplied: null,
        liveDatabasesTouched: false,
        liveWebhookTouched: false,
      };
    }

    let resolvedActors;
    let resolvedPeriods;
    if (fixture) {
      resolvedActors = {
        ...fixture.actors,
        partner: skipPartnerCheck ? null : fixture.actors.partner,
      };
      resolvedPeriods = options.periods
        ? await resolveRehearsalPeriods(client, { periods: options.periods })
        : fixture.periods;
    } else {
      const rawActors = await resolveRehearsalActors(client, options.actors ?? null);
      if (skipPartnerCheck && rawActors?.partner) {
        throw new Error("Cannot combine --skip-partner-check with a partner actor.");
      }
      resolvedActors = rawActors
        ? { ...rawActors, partner: skipPartnerCheck ? null : rawActors.partner }
        : null;
      resolvedPeriods = await resolveRehearsalPeriods(client, {
        periods: options.periods ?? null,
        autoPeriods: Boolean(options.autoPeriods),
      });
    }

    const snapOpts = {
      actors: resolvedActors,
      periods: resolvedPeriods,
      preExistingWorkerId: fixture?.preExistingProfile?.workerId ?? options.preExistingWorkerId ?? null,
    };

    // Stage 1 — Phase 1 Read-Only Dry-Run
    const stage1DryRun = await runWorkerIdentityDryRun(client, {
      sourceMode: ephemeral ? "fixture" : "database",
    });

    // Stage 2 — BEFORE Reconciliation Snapshot
    const stage2Before = await captureReconciliationSnapshot(client, snapOpts);

    // Stage 3 — Backfill Apply (Run #1) + Idempotent Re-Run (Run #2)
    const run1 = await applyWorkerIdentityBackfill(client, {
      runLabel: "phase6-rehearsal-run1",
      actorUserId: snapOpts.actors?.admin?.app ?? null,
      dryRunSummary: stage1DryRun.summary,
    });
    const afterRun1 = await captureReconciliationSnapshot(client, snapOpts);

    const run2 = await applyWorkerIdentityBackfill(client, {
      runLabel: "phase6-rehearsal-run2-idempotency",
      actorUserId: snapOpts.actors?.admin?.app ?? null,
      dryRunSummary: stage1DryRun.summary,
    });
    const afterRun2 = await captureReconciliationSnapshot(client, snapOpts);

    // Stage 4 — AFTER Reconciliation Audit (Run #1 & Run #2 vs BEFORE + Dry-Run projections)
    const auditRun1 = compareReconciliationSnapshots(stage2Before, afterRun1, "after_apply");
    const auditRun2 = compareReconciliationSnapshots(stage2Before, afterRun2, "after_apply");
    const idempotencyZeroDelta =
      run2.createdProfiles === 0 &&
      run2.createdAliases === 0 &&
      run2.createdHolds === 0 &&
      run2.linkedEntries === 0 &&
      run2.counterBefore === run2.counterAfter;
    const dryRunProjectionParity = {
      profilesMatch: run1.createdProfiles === stage1DryRun.summary.projected.projected_root_profiles,
      aliasesMatch: run1.createdAliases === stage1DryRun.summary.projected.projected_aliases,
      holdsMatch: run1.createdHolds === stage1DryRun.summary.projected.pending_review_holds,
      linkedEntriesMatch: run1.linkedEntries === stage1DryRun.summary.projected.projected_aliases,
    };

    // Stage 5 — Safe Rollback Rehearsal + Clean Re-Apply (Run #3)
    const rollback1 = await rollbackWorkerIdentityBackfill(client, run1.runId);
    const postRollback = await captureReconciliationSnapshot(client, snapOpts);
    const auditRollback = compareReconciliationSnapshots(stage2Before, postRollback, "exact_rollback");

    const run3 = await applyWorkerIdentityBackfill(client, {
      runLabel: "phase6-rehearsal-run3-reapply",
      actorUserId: snapOpts.actors?.admin?.app ?? null,
      dryRunSummary: stage1DryRun.summary,
    });
    const afterRun3 = await captureReconciliationSnapshot(client, snapOpts);
    const auditRun3 = compareReconciliationSnapshots(stage2Before, afterRun3, "after_apply");
    const run3MatchesRun1 =
      run3.createdProfiles === run1.createdProfiles &&
      run3.createdAliases === run1.createdAliases &&
      run3.createdHolds === run1.createdHolds &&
      run3.linkedEntries === run1.linkedEntries &&
      run3.counterAfter === run1.counterAfter;

    // Fetch PII-safe run ledger & quarantined holds summary (masked only)
    const { rows: backfillRuns } = await client.query(`
      select run_id::text, run_label, status, counter_before::int, counter_after::int,
             cardinality(created_worker_ids)::int as created_profiles,
             cardinality(created_alias_codes)::int as created_aliases,
             cardinality(created_hold_ids)::int as created_holds,
             cardinality(linked_entry_ids)::int as linked_entries
        from public.worker_identity_backfill_runs
       order by started_at asc, run_id asc
    `);

    const { rows: quarantinedHolds } = await client.query(`
      select hold_id::text,
             hold_status,
             hold_reason,
             case
               when national_id_normalized is not null
                 then left(national_id_normalized, 3) || '******' || right(national_id_normalized, 3)
               else null
             end as national_id_masked,
             case
               when national_id_normalized is not null
                 then 'CCCD#' || left(encode(sha256(convert_to(national_id_normalized, 'UTF8')), 'hex'), 8)
               else null
             end as cccd_hash_ref,
             cardinality(source_entry_ids)::int as source_entry_count
        from public.worker_identity_review_holds
       order by hold_reason asc, cccd_hash_ref asc
    `);

    const snapshots = {
      before: stage2Before,
      afterRun1,
      afterRun2,
      postRollback,
      afterRun3,
    };
    const runs = {
      run1,
      run2,
      rollback1,
      run3,
      ledger: backfillRuns,
    };
    const audits = {
      auditRun1,
      auditRun2,
      idempotencyZeroDelta,
      dryRunProjectionParity,
      auditRollback,
      auditRun3,
      run3MatchesRun1,
    };

    const verdictSummary = buildRehearsalCoverage({
      stage1DryRun,
      snapshots,
      runs,
      audits,
      actors: resolvedActors,
      periods: resolvedPeriods,
      skipPartnerCheck,
    });

    return {
      schemaVersion: "worker-identity-phase6-rehearsal/1.0",
      generatedAt: new Date().toISOString(),
      verdict: verdictSummary.verdict,
      allPassed: verdictSummary.allPassed,
      executedChecksPassed: verdictSummary.executedChecksPassed,
      fullCoverage: verdictSummary.fullCoverage,
      skippedGroups: verdictSummary.skippedGroups,
      explicitlySkippedGroups: verdictSummary.explicitlySkippedGroups,
      failedGroups: verdictSummary.failedGroups,
      coverage: verdictSummary.coverage,
      environment,
      stage1DryRun: {
        readOnlyVerified: stage1DryRun.readOnlyVerified,
        transactionIsolation: stage1DryRun.transactionIsolation,
        summary: stage1DryRun.summary,
      },
      snapshots,
      runs,
      audits,
      quarantinedHolds,
    };
  } finally {
    if (ownClient && client) {
      await client.end().catch(() => {});
    }
    if (cluster) {
      await cluster.cleanup();
    }
  }
}

/**
 * Renders the concise, PII-safe T0-ready Markdown report covering coverage matrix,
 * all 5 stages, the full BEFORE / Run #1 / Run #2 / POST-ROLLBACK / Run #3 reconciliation table,
 * dry-run bucket & holds summary, environment scope note, and T0 UAT-copy runbook.
 */
export function renderPhase6RehearsalMarkdown(result) {
  const { snapshots, stage1DryRun, runs, audits, quarantinedHolds, environment, coverage } = result;
  const { before: b, afterRun1: r1, afterRun2: r2, postRollback: rb, afterRun3: r3 } = snapshots;
  const s = stage1DryRun.summary;
  const periods = b.recruitment.periods;

  const row = (label, fn, expected) => {
    const vals = [b, r1, r2, rb, r3].map(fn);
    return `| ${label} | ${vals.join(" | ")} | ${expected} |`;
  };

  const chFmt = (ch) => `D:${ch?.hrp_direct ?? 0} / CTV:${ch?.hrp_ctv ?? 0} / V:${ch?.vendor ?? 0}`;
  const pvPeriodFmt = (snap, key) => {
    if (!snap.recruitment.partnerVendorSummary) return "n/a";
    const x = snap.recruitment.partnerVendorSummary.byPeriod?.[key];
    return x ? `${x.total} (ON:${x.on}/OFF:${x.off})` : "0";
  };

  const verdictLine =
    result.verdict === "FULL_PASS"
      ? `**FULL_PASS** (0 drift across all executed dimensions; 0 required groups skipped${result.explicitlySkippedGroups?.length ? `; explicitly opted-out: ${result.explicitlySkippedGroups.join(", ")}` : ""})`
      : result.verdict === "PARTIAL_INCOMPLETE"
        ? `**PARTIAL_INCOMPLETE** (\`allPassed: false\` — executed checks passed, but ${result.skippedGroups.length} required coverage group(s) were skipped: ${result.skippedGroups.map((g) => `\`${g}\``).join(", ")})`
        : `**FAILED** (\`allPassed: false\` — failed group(s): ${(result.failedGroups ?? []).map((g) => `\`${g}\``).join(", ") || "unknown"})`;

  const scopeNotice =
    environment.mode === "ephemeral-pg18-synthetic"
      ? `> This rehearsal executed exclusively against an **isolated ephemeral local PostgreSQL 18 cluster** (\`LC_COLLATE='${environment.locale.collate}'\`, \`LC_CTYPE='${environment.locale.ctype}'\`, all ${environment.migrationsApplied} migrations applied, torn down cleanly on exit) populated with a deterministic synthetic UAT-like dataset. **No live UAT database, no live production database, and no live \`HRpartner-survey\` webhook were touched.** Use the Operator Runbook in Section 6 when T0 authorizes running against an isolated UAT copy.`
      : `> This rehearsal executed against an **isolated external database copy** (\`mode='${environment.mode}'\`, \`LC_COLLATE='${environment.locale.collate}'\`, \`LC_CTYPE='${environment.locale.ctype}'\`). **No live \`HRpartner-survey\` webhook was touched.** Verify Section 1 Coverage Matrix before accepting this run.`;

  const fmtNotes = (g) => {
    if (g.status === "FAILED") return `Failures: ${g.failureReasons.slice(0, 3).join("; ")}`;
    if (g.status === "SKIPPED_MISSING_INPUT") return `Missing: ${g.missingInputs.map((f) => `\`${f}\``).join(", ")}`;
    if (g.status === "SKIPPED_EXPLICIT") return g.note ?? "Explicitly skipped";
    return "-";
  };

  const c = coverage;
  const coverageRows = c
    ? [
        `| \`dryRun\` | \`${c.dryRun.status}\` | ${c.dryRun.totalRows} rows (${c.dryRun.activeSubmitted} active; projected ${c.dryRun.projectedProfiles} profiles, ${c.dryRun.projectedAliases} aliases, ${c.dryRun.projectedHolds} holds) | ${fmtNotes(c.dryRun)} |`,
        `| \`identityAndEpisodes\` | \`${c.identityAndEpisodes.status}\` | ${c.identityAndEpisodes.totalEpisodes} episodes (${c.identityAndEpisodes.mappedAfterRun1} mapped after Run #1), ${c.identityAndEpisodes.triggersMonitored} triggers monitored | ${fmtNotes(c.identityAndEpisodes)} |`,
        `| \`legacyCodeResolution\` | \`${c.legacyCodeResolution.status}\` | ${c.legacyCodeResolution.totalLegacyCodes} \`hrp-\` (${c.legacyCodeResolution.resolvedPercent}%), ${c.legacyCodeResolution.nldResolvedFound}/${c.legacyCodeResolution.nldTotal} \`NLD-\` | ${fmtNotes(c.legacyCodeResolution)} |`,
        `| \`linkedSubsystems\` | \`${c.linkedSubsystems.status}\` | ${c.linkedSubsystems.workerAccounts} accts, ${c.linkedSubsystems.workerAccountLinks} links, ${c.linkedSubsystems.attendanceEvents} attend, ${c.linkedSubsystems.salaryAdvanceRequests} sal-adv, ${c.linkedSubsystems.documentVersions} docs, ${c.linkedSubsystems.employmentStatusEvents} status events | ${fmtNotes(c.linkedSubsystems)} |`,
        `| \`editHistoryAndPermissions\` | \`${c.editHistoryAndPermissions.status}\` | admin RPC: ${c.editHistoryAndPermissions.adminRpcChecked ? `checked (${c.editHistoryAndPermissions.historySearchCount} rows)` : "not run"}; non-admin denial: ${c.editHistoryAndPermissions.nonAdminDenialChecked ? `checked (${c.editHistoryAndPermissions.nonAdminDeniedHistory}/${c.editHistoryAndPermissions.nonAdminDeniedHolds})` : "not run"} | ${fmtNotes(c.editHistoryAndPermissions)} |`,
        `| \`reportingSqlBaseline\` | \`${c.reportingSqlBaseline.status}\` | ${c.reportingSqlBaseline.periodsObservedCount} period(s) observed (${chFmt(c.reportingSqlBaseline.totalsByChannel)}) | ${fmtNotes(c.reportingSqlBaseline)} |`,
        `| \`reportingScopedFactsAndOverview\` | \`${c.reportingScopedFactsAndOverview.status}\` | ${c.reportingScopedFactsAndOverview.periodsCheckedCount} periods checked${c.reportingScopedFactsAndOverview.periodKeys.length ? ` (${c.reportingScopedFactsAndOverview.periodKeys.join(", ")})` : ""}${c.reportingScopedFactsAndOverview.androidInvariantsVerified ? "; Android invariants PASS" : ""} | ${fmtNotes(c.reportingScopedFactsAndOverview)} |`,
        `| \`partnerVendorSummary\` | \`${c.partnerVendorSummary.status}\` | ${c.partnerVendorSummary.periodsCheckedCount} periods checked${c.partnerVendorSummary.periodKeys.length ? ` (${c.partnerVendorSummary.periodKeys.join(", ")})` : ""}${c.partnerVendorSummary.vendorId ? `; vendor \`${c.partnerVendorSummary.vendorId}\`` : ""} | ${fmtNotes(c.partnerVendorSummary)} |`,
        `| \`idempotencyAndRollback\` | \`${c.idempotencyAndRollback.status}\` | Run #1 -> Run #2 (${c.idempotencyAndRollback.run2ZeroDelta ? "0 delta" : "DRIFT"}) -> Rollback (${c.idempotencyAndRollback.rollbackExactMatch ? "=== BEFORE" : "DRIFT"}) -> Run #3 (${c.idempotencyAndRollback.run3MatchesRun1 ? "=== Run #1" : "DRIFT"}) | ${fmtNotes(c.idempotencyAndRollback)} |`,
      ]
    : [];

  const scopedPeriodRows =
    periods.length > 0
      ? periods.map((p) =>
          row(
            `\`scoped_facts\` ${p.key} (\`D/CTV/V\`)`,
            (x) => {
              const sf = x.recruitment.scopedFactsByPeriod[p.key];
              return sf ? chFmt(sf.byChannel) : "n/a";
            },
            c?.reportingScopedFactsAndOverview?.status === "PASSED"
              ? "`BEFORE === AFTER` + entry_id hash match"
              : `\`${c?.reportingScopedFactsAndOverview?.status ?? "SKIPPED_MISSING_INPUT"}\``,
          ),
        )
      : [
          row(
            "`scoped_facts` (0 periods checked)",
            () => "n/a",
            `\`${c?.reportingScopedFactsAndOverview?.status ?? "SKIPPED_MISSING_INPUT"}\``,
          ),
        ];

  const overviewPeriodRows =
    periods.length > 0
      ? periods.map((p) =>
          row(
            `\`reporting_overview\` ${p.key} (hired / working / \`D/CTV/V\`)`,
            (x) => {
              const ov = x.recruitment.reportingOverviewByPeriod[p.key];
              return ov ? `${ov.hiredInPeriod} / ${ov.workingCount} / ${chFmt(ov.byChannel)}` : "n/a";
            },
            c?.reportingScopedFactsAndOverview?.status === "PASSED"
              ? "`BEFORE === AFTER` + Android invariants PASS"
              : `\`${c?.reportingScopedFactsAndOverview?.status ?? "SKIPPED_MISSING_INPUT"}\``,
          ),
        )
      : [
          row(
            "`reporting_overview` (0 periods checked)",
            () => "n/a",
            `\`${c?.reportingScopedFactsAndOverview?.status ?? "SKIPPED_MISSING_INPUT"}\``,
          ),
        ];

  const partnerPeriodRows =
    periods.length > 0
      ? periods.map((p) =>
          row(
            `\`partner_vendor_recruitment_summary\` ${p.key}`,
            (x) => pvPeriodFmt(x, p.key),
            c?.partnerVendorSummary?.status === "PASSED"
              ? "`BEFORE === AFTER` (0 vendor drift)"
              : `\`${c?.partnerVendorSummary?.status ?? "SKIPPED_MISSING_INPUT"}\``,
          ),
        )
      : [
          row(
            "`partner_vendor_recruitment_summary` (0 periods checked)",
            () => "n/a",
            `\`${c?.partnerVendorSummary?.status ?? "SKIPPED_MISSING_INPUT"}\``,
          ),
        ];

  const lines = [
    "# Phase 6.1 Worker Identity — Data Dry-Run, Idempotent Backfill, Reconciliation Audit & Safe Rollback Rehearsal Report",
    "",
    `- **Overall Verdict**: ${verdictLine}`,
    `- **allPassed / fullCoverage / executedChecksPassed**: \`${result.allPassed}\` / \`${result.fullCoverage}\` / \`${result.executedChecksPassed}\``,
    `- **Generated At**: \`${result.generatedAt}\``,
    `- **Environment Mode**: \`${environment.mode}\` (\`LC_COLLATE='${environment.locale.collate}'\`, \`LC_CTYPE='${environment.locale.ctype}'\`, migrations applied: \`${environment.migrationsApplied ?? "pre-migrated"}\`)`,
    `- **PII Safety**: Zero raw 12-digit CCCDs, 9-digit CMNDs, DOBs, phones, or full names emitted in this report.`,
    "",
    "> **Environment Scope Notice (Honest Boundary)**",
    scopeNotice,
    "",
    "## 1. Coverage & Skipped Checks Table",
    "",
    "| Verification Group | Status | Checked / Scope | Missing CLI Flags / Notes |",
    "| --- | --- | --- | --- |",
    ...coverageRows,
    ...(result.skippedGroups?.length
      ? [
          "",
          `> **Skipped Required Groups (${result.skippedGroups.length})**: ${result.skippedGroups.map((g) => `\`${g}\``).join(", ")}. Re-run with the missing CLI flags listed above to achieve \`verdict: FULL_PASS\` (\`allPassed: true\`).`,
        ]
      : []),
    "",
    "## 2. Stage-by-Stage Execution Ledger",
    "",
    "| Stage / Run | Status | Profiles Δ | Aliases Δ | Holds Δ | Entries Linked Δ | `NLD-` Counter | Verdict |",
    "| --- | --- | ---: | ---: | ---: | ---: | --- | --- |",
    `| Stage 1 — Phase 1 Dry-Run (\`${stage1DryRun.transactionIsolation}\`) | READ_ONLY | 0 | 0 | 0 | 0 | ${b.identity.counterLastValue} → ${b.identity.counterLastValue} | PASS (projected ${s.projected.projected_root_profiles} profiles, ${s.projected.projected_aliases} aliases, ${s.projected.pending_review_holds} holds) |`,
    `| Stage 3a — Backfill Apply (Run #1) | \`${runs.run1.status}\` | +${runs.run1.createdProfiles} | +${runs.run1.createdAliases} | +${runs.run1.createdHolds} | +${runs.run1.linkedEntries} | ${runs.run1.counterBefore} → ${runs.run1.counterAfter} | ${audits.auditRun1.ok && Object.values(audits.dryRunProjectionParity).every(Boolean) ? "PASS (exact dry-run parity, 0 drift)" : "FAIL"} |`,
    `| Stage 3b — Idempotency Re-Run (Run #2) | \`${runs.run2.status}\` | +${runs.run2.createdProfiles} | +${runs.run2.createdAliases} | +${runs.run2.createdHolds} | +${runs.run2.linkedEntries} | ${runs.run2.counterBefore} → ${runs.run2.counterAfter} | ${audits.idempotencyZeroDelta && audits.auditRun2.ok ? "PASS (0 new rows, 0 counter burn)" : "FAIL"} |`,
    `| Stage 5a — Safe Rollback of Run #1 | \`${runs.rollback1.status}\` | -${runs.rollback1.deletedProfiles} | -${runs.rollback1.deletedAliases} | -${runs.rollback1.deletedHolds} | -${runs.rollback1.unlinkedEntries} | ${runs.run1.counterAfter} → ${runs.rollback1.counterAfterRollback} | ${audits.auditRollback.ok ? "PASS (`POST_ROLLBACK === BEFORE`)" : "FAIL"} |`,
    `| Stage 5b — Clean Re-Apply (Run #3) | \`${runs.run3.status}\` | +${runs.run3.createdProfiles} | +${runs.run3.createdAliases} | +${runs.run3.createdHolds} | +${runs.run3.linkedEntries} | ${runs.run3.counterBefore} → ${runs.run3.counterAfter} | ${audits.auditRun3.ok && audits.run3MatchesRun1 ? "PASS (repeatable recovery)" : "FAIL"} |`,
    "",
    "## 3. Full Reconciliation Audit Table (`BEFORE` → `Run #1` → `Run #2` → `POST-ROLLBACK` → `Run #3`)",
    "",
    "| Dimension / Metric | BEFORE | AFTER Run #1 | AFTER Run #2 | POST-ROLLBACK | AFTER Run #3 | Audit Check |",
    "| --- | ---: | ---: | ---: | ---: | ---: | --- |",
    row("Canonical `worker_profiles` (active)", (x) => x.identity.activeProfiles, "Pre-existing + backfilled; exact revert"),
    row("Profiles by status (`VERIFIED` / `PENDING` / `LEGACY`)", (x) => `${x.identity.byStatus.VERIFIED}/${x.identity.byStatus.PENDING_VERIFICATION}/${x.identity.byStatus.LEGACY_UNVERIFIED}`, "QR+docs → VERIFIED; others → PENDING"),
    row("Zero-episode canonical profiles", (x) => x.identity.zeroEpisodeProfiles, "Pre-existing 0-ep profile preserved"),
    row("`worker_code_counters` (`NLD-` last_value)", (x) => x.identity.counterLastValue, "Idempotent on Run #2; rewound safely on rollback"),
    row("Active `worker_code_aliases` (`LEGACY_ENTRY_CODE`)", (x) => x.identity.activeLegacyAliases, "Matches mapped active episodes"),
    row("OPEN `worker_identity_review_holds` (Conflict / MissingDOB / Transfer)", (x) => `${x.identity.openHoldsByReason.LEGACY_IDENTITY_CONFLICT}/${x.identity.openHoldsByReason.LEGACY_MISSING_DOB}/${x.identity.openHoldsByReason.AMBIGUOUS_MULTI_SOURCE_TRANSFER}`, "Quarantined only; 0 spurious transfer holds"),
    row("`worker_profile_revisions` rows", (x) => x.identity.profileRevisions, "Pre-existing + 1 per backfilled profile"),
    row("`worker_identity_transfer_notifications` rows", (x) => x.identity.transferNotifications, "0 drift (no retroactive PM spam)"),
    row("Total `direct_entries` episodes", (x) => x.episodes.total, "`BEFORE === AFTER` (0 deleted/created)"),
    row("`direct_entries` mapped / unmapped (`worker_id`)", (x) => `${x.episodes.mapped}/${x.episodes.unmapped}`, "Mapped on Apply; restored on Rollback"),
    row("Lifecycle: Active Submitted / Draft / Review / Voided / Deleted", (x) => `${x.episodes.byLifecycle.activeSubmitted}/${x.episodes.byLifecycle.draft}/${x.episodes.byLifecycle.review}/${x.episodes.byLifecycle.voided}/${x.episodes.byLifecycle.deleted}`, "`BEFORE === AFTER`"),
    row("Active status: ON(started) / ON(future) / OFF / UNCONFIRMED", (x) => `${x.episodes.activeByEmploymentStatus.ON_STARTED}/${x.episodes.activeByEmploymentStatus.ON_FUTURE}/${x.episodes.activeByEmploymentStatus.OFF}/${x.episodes.activeByEmploymentStatus.UNCONFIRMED}`, "`BEFORE === AFTER`"),
    row("`intake_confirmation_status`: CONFIRMED / PENDING / FuturePending", (x) => `${x.episodes.byIntakeConfirmation.CONFIRMED}/${x.episodes.byIntakeConfirmation.PENDING}/${x.episodes.byIntakeConfirmation.transferActivationPending}`, "`BEFORE === AFTER` (0 historical flip)"),
    row("`direct_entries` immutable SHA-256 (prefix)", (x) => `\`${x.episodes.immutableFingerprintSha256.slice(0, 12)}\``, "Byte-for-byte identical across all 5 states"),
    row("Legacy `hrp-` resolution (`found` / total, alias / unmapped)", (x) => `${x.legacyCodeResolution.resolvedFound}/${x.legacyCodeResolution.totalCodes} (${x.legacyCodeResolution.resolvedViaAlias}/${x.legacyCodeResolution.resolvedUnmapped})`, "100% resolved, 0 mismatches"),
    row("Canonical `NLD-` resolution (`found` / total)", (x) => `${x.legacyCodeResolution.nldResolvedFound}/${x.legacyCodeResolution.nldTotal}`, "100% resolved"),
    row("Edit history (`direct_entry_revisions` / `worker_edit_history_search`)", (x) => `${x.historyAndPerms.entryRevisionsTotal}/${x.historyAndPerms.workerEditHistorySearchCount ?? "n/a"}`, c?.editHistoryAndPermissions?.adminRpcChecked ? "`BEFORE === AFTER`" : "`SKIPPED_MISSING_INPUT`"),
    row("Profile edit history RPC (`worker_identity_list_profile_edit_history`)", (x) => x.historyAndPerms.profileEditHistoryCount ?? "n/a", c?.editHistoryAndPermissions?.adminRpcChecked ? "Includes BACKFILL_APPLY revisions; reverts cleanly" : "`SKIPPED_MISSING_INPUT`"),
    row("Permission boundary (non-admin denied history / holds)", (x) => `${x.historyAndPerms.nonAdminDeniedHistory ?? "n/a"}/${x.historyAndPerms.nonAdminDeniedHolds ?? "n/a"}`, c?.editHistoryAndPermissions?.nonAdminDenialChecked ? "`true/true` across all 5 states" : "`SKIPPED_MISSING_INPUT`"),
    row("`worker_accounts` (total / ACTIVE) & `links` (total / VERIFIED)", (x) => `${x.downstream.workerAccounts.total}(${x.downstream.workerAccounts.active}) / ${x.downstream.workerAccountEntryLinks.total}(${x.downstream.workerAccountEntryLinks.verified})`, "`BEFORE === AFTER` (hashes match)"),
    row("`worker_attendance_events` (total / distinct entries)", (x) => `${x.downstream.workerAttendanceEvents.total}/${x.downstream.workerAttendanceEvents.distinctEntries}`, "`BEFORE === AFTER` (hash match)"),
    row("`salary_advance_requests` (total / VND)", (x) => `${x.downstream.salaryAdvanceRequests.total}/${x.downstream.salaryAdvanceRequests.sumVnd}`, "`BEFORE === AFTER` (hash match)"),
    row("Documents (`CCCD_F/B/PORTRAIT/CONTRACT` / current)", (x) => `${x.downstream.documents.byType.CCCD_FRONT}/${x.downstream.documents.byType.CCCD_BACK}/${x.downstream.documents.byType.WORKER_PORTRAIT}/${x.downstream.documents.byType.EMPLOYMENT_CONTRACT} (${x.downstream.documents.currentDocsTotal})`, "`BEFORE === AFTER`"),
    row("`direct_entry_employment_status_events` (total)", (x) => x.downstream.employmentStatusEvents.total, "`BEFORE === AFTER` (hash match)"),
    row("Recruitment SQL totals (`D` / `CTV` / `V`)", (x) => chFmt(x.recruitment.sqlTotalsByChannel), "`BEFORE === AFTER` (0 drift)"),
    ...scopedPeriodRows,
    ...overviewPeriodRows,
    ...partnerPeriodRows,
    row("DB Triggers enabled (`version_guard`/`transfer_trg`/`rev_immut`)", (x) => `${x.triggers.direct_entry_version_guard}/${x.triggers.worker_identity_direct_entry_transfer_trg}/${x.triggers.worker_profile_revisions_immutable}`, "All `O` (origin/enabled)"),
    "",
    "## 4. Dry-Run Bucket Summary (Stage 1 — Read-Only)",
    "",
    "| Dry-Run Bucket / Metric | Entries | Action During Backfill |",
    "| --- | ---: | --- |",
    `| \`PROVISIONAL_SINGLE_CCCD12\` | ${s.activeBuckets.PROVISIONAL_SINGLE_CCCD12} | Create canonical \`NLD-\` profile, link \`direct_entries.worker_id\`, register \`LEGACY_ENTRY_CODE\` alias |`,
    `| \`PROVISIONAL_CLUSTER_CLEAN\` | ${s.activeBuckets.PROVISIONAL_CLUSTER_CLEAN} | Create 1 canonical \`NLD-\` per CCCD-12 (incl. NFC/NFD Vietnamese case/whitespace, A OFF→B ON, A+B active, future-dated, A/B/C parallel), link all episodes & aliases without flipping historical \`CONFIRMED\` |`,
    `| \`REVIEW_IDENTITY_CONFLICT\` | ${s.activeBuckets.REVIEW_IDENTITY_CONFLICT} | Quarantine: insert OPEN \`LEGACY_IDENTITY_CONFLICT\` hold; leave \`worker_id IS NULL\` |`,
    `| \`REVIEW_MISSING_DOB\` | ${s.activeBuckets.REVIEW_MISSING_DOB} | Quarantine: insert OPEN \`LEGACY_MISSING_DOB\` hold; leave \`worker_id IS NULL\` |`,
    `| \`LEGACY_CMND_9\` | ${s.activeBuckets.LEGACY_CMND_9} | Leave \`worker_id IS NULL\` (valid 9-digit CMND; no permanent \`NLD-\` minted until upgraded to CCCD-12) |`,
    `| \`MISSING_OR_INVALID_CCCD\` | ${s.activeBuckets.MISSING_OR_INVALID_CCCD} | Leave \`worker_id IS NULL\` (missing or invalid \`000000000\` CMND; requires ops verification) |`,
    `| Excluded: \`DRAFT\` / \`REVIEW\` | ${s.unsubmittedDraft} | Untouched (\`worker_id IS NULL\`) |`,
    `| Excluded: \`VOIDED\` / \`DELETED\` | ${s.deletedOrVoided} | Untouched (\`worker_id IS NULL\`) |`,
    "",
    "## 5. Quarantined Review Holds Summary (PII-Masked)",
    "",
    "| Hold Reason | Status | Masked CCCD | Hash Ref | Source Episodes |",
    "| --- | --- | --- | --- | ---: |",
    ...(quarantinedHolds.length > 0
      ? quarantinedHolds.map(
          (h) =>
            `| \`${h.hold_reason}\` | \`${h.hold_status}\` | \`${h.national_id_masked ?? "-"}\` | \`${h.cccd_hash_ref ?? "-"}\` | ${h.source_entry_count} |`,
        )
      : ["| *(none)* | - | - | - | 0 |"]),
    "",
    "## 6. Operator Runbook — Executing Against an Isolated UAT Copy (T0 Approval Required)",
    "",
    "When T0 prepares a dedicated **isolated UAT PostgreSQL copy** (never run rehearsal/rollback on live UAT/Prod):",
    "",
    "```bash",
    "# 1. Read-only Phase 1 Dry-Run first (strict REPEATABLE READ READ ONLY, zero mutations):",
    "node scripts/worker-identity-phase1-dry-run.mjs --database-url \"$ISOLATED_UAT_COPY_URL\" --markdown --out /tmp/phase1-dry-run-uat-copy.md",
    "",
    "# 2. Full 5-stage rehearsal with 100% actor, permission & reporting coverage (fails closed with exit 1 if any required group is skipped):",
    "node scripts/worker-identity-phase6-rehearsal.mjs \\",
    "  --database-url \"$ISOLATED_UAT_COPY_URL\" \\",
    "  --confirm-isolated-copy \\",
    "  --rehearse-all \\",
    "  --admin-app-user-id \"$UAT_ADMIN_APP_USER_ID\" \\",
    "  --non-admin-app-user-id \"$UAT_NON_ADMIN_APP_USER_ID\" \\",
    "  --partner-app-user-id \"$UAT_PARTNER_APP_USER_ID\" \\",
    "  --periods \"2026-10,2026-11,2026-12\" \\",
    "  --markdown --out /tmp/phase6-rehearsal-uat-copy.md",
    "#   Notes: auth_subject is auto-resolved from public.direct_entry_app_users (override via --*-auth-user-id if needed).",
    "#   Use --auto-periods to derive all YYYY-MM months present in direct_entries.first_work_date, --config <json> to load flags from JSON,",
    "#   --skip-partner-check ONLY if target has 0 partner accounts, or --allow-partial to allow exit 0 on PARTIAL_INCOMPLETE (allPassed stays false).",
    "",
    "# 3. Apply-only (single idempotent production/UAT backfill apply after dry-run & rehearsal sign-off):",
    "node scripts/worker-identity-phase6-rehearsal.mjs --database-url \"$TARGET_DB_URL\" --confirm-isolated-copy --apply --admin-app-user-id \"$UAT_ADMIN_APP_USER_ID\" --run-label \"uat-backfill-$(date +%Y%m%d)\" --json",
    "",
    "# 4. Emergency rollback of a specific run_id (fails closed if any post-apply live edits occurred on backfilled profiles):",
    "node scripts/worker-identity-phase6-rehearsal.mjs --database-url \"$TARGET_DB_URL\" --confirm-isolated-copy --rollback-run \"<RUN_UUID>\" --json",
    "```",
    "",
    "### Operational Caveats for T0",
    "- **Fail-Closed Coverage Gate:** External-copy rehearsals exit `1` with `verdict: PARTIAL_INCOMPLETE` and `allPassed: false` whenever `--admin-app-user-id`, `--non-admin-app-user-id`, `--partner-app-user-id` (unless `--skip-partner-check`), or `--periods` / `--auto-periods` are omitted.",
    "- **Trigger Lock Window:** Linking historical `direct_entries.worker_id` temporarily disables `worker_identity_direct_entry_transfer_trg` inside the single apply transaction (requiring table-owner role such as `postgres` and taking a brief `ACCESS EXCLUSIVE` lock on `public.direct_entries`) so existing multi-active clusters (`multiActiveOnClusters`) are NOT retroactively flipped from `CONFIRMED` to `PENDING` and PMs are NOT spammed. Schedule apply during a short maintenance window.",
    "- **Rollback Safety Barrier:** `rollbackWorkerIdentityBackfill` fails closed if any backfilled `worker_profiles` row has `version > 1`, was merged, gained external episodes, or triggered transfer notifications after apply; it also leaves `worker_code_counters` monotonic if concurrent `NLD-` allocations occurred after the run.",
    "",
  ];

  return lines.join("\n");
}

function loadConfigJson(configPath) {
  const raw = readFileSync(configPath, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`Invalid --config JSON in ${configPath}: expected a JSON object.`);
  }
  return {
    adminAppUserId: parsed.adminAppUserId ?? parsed.admin_app_user_id ?? undefined,
    adminAuthUserId: parsed.adminAuthUserId ?? parsed.admin_auth_user_id ?? undefined,
    nonAdminAppUserId: parsed.nonAdminAppUserId ?? parsed.non_admin_app_user_id ?? undefined,
    nonAdminAuthUserId: parsed.nonAdminAuthUserId ?? parsed.non_admin_auth_user_id ?? undefined,
    partnerAppUserId: parsed.partnerAppUserId ?? parsed.partner_app_user_id ?? undefined,
    partnerAuthUserId: parsed.partnerAuthUserId ?? parsed.partner_auth_user_id ?? undefined,
    periods: parsed.periods ?? undefined,
    autoPeriods: parsed.autoPeriods ?? parsed.auto_periods ?? undefined,
    skipPartnerCheck: parsed.skipPartnerCheck ?? parsed.skip_partner_check ?? undefined,
    allowPartial: parsed.allowPartial ?? parsed.allow_partial ?? undefined,
    runLabel: parsed.runLabel ?? parsed.run_label ?? undefined,
  };
}

export function parseCliArgs(argv) {
  const cli = {};
  const takeValue = (flag, inlineVal, idx) => {
    const val = inlineVal !== undefined ? inlineVal : argv[idx + 1];
    if (val === undefined || val === "" || (inlineVal === undefined && val.startsWith("--"))) {
      throw new Error(`Missing value for CLI argument: ${flag}`);
    }
    return { val, advance: inlineVal === undefined ? 1 : 0 };
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const eqIdx = token.startsWith("--") ? token.indexOf("=") : -1;
    const flag = eqIdx > 0 ? token.slice(0, eqIdx) : token;
    const inlineVal = eqIdx > 0 ? token.slice(eqIdx + 1) : undefined;

    if (flag === "--ephemeral") cli.ephemeral = true;
    else if (flag === "--confirm-isolated-copy") cli.confirmIsolatedCopy = true;
    else if (flag === "--rehearse-all") cli.mode = "rehearse-all";
    else if (flag === "--apply") cli.mode = "apply";
    else if (flag === "--json") cli.format = "json";
    else if (flag === "--markdown") cli.format = "markdown";
    else if (flag === "--auto-periods") cli.autoPeriods = true;
    else if (flag === "--skip-partner-check") cli.skipPartnerCheck = true;
    else if (flag === "--allow-partial") cli.allowPartial = true;
    else {
      const valueMap = {
        "--database-url": "databaseUrl",
        "--rollback-run": "rollbackRunId",
        "--run-label": "runLabel",
        "--out": "outFile",
        "--config": "configPath",
        "--admin-app-user-id": "adminAppUserId",
        "--admin-auth-user-id": "adminAuthUserId",
        "--non-admin-app-user-id": "nonAdminAppUserId",
        "--non-admin-auth-user-id": "nonAdminAuthUserId",
        "--partner-app-user-id": "partnerAppUserId",
        "--partner-auth-user-id": "partnerAuthUserId",
        "--periods": "periods",
      };
      const targetKey = valueMap[flag];
      if (!targetKey) {
        throw new Error(`Unknown CLI argument: ${token}`);
      }
      const { val, advance } = takeValue(flag, inlineVal, i);
      i += advance;
      cli[targetKey] = val;
      if (flag === "--rollback-run") cli.mode = "rollback-run";
    }
  }

  const cfg = cli.configPath ? loadConfigJson(cli.configPath) : {};
  const pick = (key, fallback = null) => (cli[key] !== undefined ? cli[key] : cfg[key] !== undefined ? cfg[key] : fallback);

  const opts = {
    ephemeral: Boolean(cli.ephemeral),
    databaseUrl: cli.databaseUrl ?? process.env.DATABASE_URL ?? null,
    confirmIsolatedCopy: Boolean(cli.confirmIsolatedCopy),
    mode: cli.mode ?? "rehearse-all", // rehearse-all | apply | rollback-run
    rollbackRunId: cli.rollbackRunId ?? null,
    runLabel: pick("runLabel", "phase6-operator-backfill"),
    format: cli.format ?? "markdown",
    outFile: cli.outFile ?? null,
    configPath: cli.configPath ?? null,
    adminAppUserId: pick("adminAppUserId", null),
    adminAuthUserId: pick("adminAuthUserId", null),
    nonAdminAppUserId: pick("nonAdminAppUserId", null),
    nonAdminAuthUserId: pick("nonAdminAuthUserId", null),
    partnerAppUserId: pick("partnerAppUserId", null),
    partnerAuthUserId: pick("partnerAuthUserId", null),
    periods: pick("periods", null),
    autoPeriods: Boolean(pick("autoPeriods", false)),
    skipPartnerCheck: Boolean(pick("skipPartnerCheck", false)),
    allowPartial: Boolean(pick("allowPartial", false)),
  };

  // Validate formats and flag combinations upfront before opening any DB connection
  for (const [key, flag] of [
    ["adminAppUserId", "--admin-app-user-id"],
    ["adminAuthUserId", "--admin-auth-user-id"],
    ["nonAdminAppUserId", "--non-admin-app-user-id"],
    ["nonAdminAuthUserId", "--non-admin-auth-user-id"],
    ["partnerAppUserId", "--partner-app-user-id"],
    ["partnerAuthUserId", "--partner-auth-user-id"],
    ["rollbackRunId", "--rollback-run"],
  ]) {
    if (opts[key] !== null) opts[key] = assertUuid(opts[key], flag);
  }
  if (opts.adminAuthUserId && !opts.adminAppUserId) {
    throw new Error("--admin-auth-user-id requires --admin-app-user-id.");
  }
  if (opts.nonAdminAuthUserId && !opts.nonAdminAppUserId) {
    throw new Error("--non-admin-auth-user-id requires --non-admin-app-user-id.");
  }
  if (opts.partnerAuthUserId && !opts.partnerAppUserId) {
    throw new Error("--partner-auth-user-id requires --partner-app-user-id.");
  }
  if (opts.skipPartnerCheck && (opts.partnerAppUserId || opts.partnerAuthUserId)) {
    throw new Error("Cannot combine --skip-partner-check with --partner-app-user-id / --partner-auth-user-id.");
  }
  if (opts.periods !== null) {
    opts.periods = parsePeriodKeys(opts.periods);
  }

  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));

  if (!opts.ephemeral) {
    if (!opts.databaseUrl) {
      throw new Error("Specify --ephemeral OR --database-url <url> --confirm-isolated-copy.");
    }
    if (!opts.confirmIsolatedCopy) {
      throw new Error(
        "SAFETY_GUARD: Refusing to mutate external database without --confirm-isolated-copy.",
      );
    }
  }

  let output;
  if (opts.mode === "rehearse-all") {
    let result;
    if (opts.ephemeral) {
      result = await runPhase6Rehearsal({
        ephemeral: true,
        periods: opts.periods,
        skipPartnerCheck: opts.skipPartnerCheck,
      });
    } else {
      const client = new Client({
        connectionString: opts.databaseUrl,
        ssl: resolveSslForUrl(opts.databaseUrl),
        application_name: "worker_identity_phase6_rehearsal",
      });
      await client.connect();
      try {
        const actors = await resolveRehearsalActors(client, opts);
        const periods = await resolveRehearsalPeriods(client, {
          periods: opts.periods,
          autoPeriods: opts.autoPeriods,
        });
        result = await runPhase6Rehearsal({
          ephemeral: false,
          client,
          actors,
          periods,
          skipPartnerCheck: opts.skipPartnerCheck,
        });
      } finally {
        await client.end().catch(() => {});
      }
    }

    output =
      opts.format === "json" ? JSON.stringify(result, null, 2) : renderPhase6RehearsalMarkdown(result);

    if (!result.executedChecksPassed) {
      const skipSuffix =
        result.skippedGroups.length > 0 ? `, skippedGroups=[${result.skippedGroups.join(", ")}]` : "";
      process.stderr.write(
        `Phase 6.1 rehearsal FAILED (verdict=${result.verdict}, failedGroups=[${result.failedGroups.join(", ")}]${skipSuffix}).\n`,
      );
      process.exitCode = 1;
    } else if (!result.fullCoverage) {
      const skipDetail = result.skippedGroups
        .map((g) => `${g} (missing: ${result.coverage[g].missingInputs.join(", ")})`)
        .join("; ");
      if (opts.allowPartial) {
        process.stderr.write(
          `Phase 6.1 rehearsal PARTIAL_INCOMPLETE (exit 0 permitted via --allow-partial; allPassed=false). Skipped groups: ${skipDetail}\n`,
        );
      } else {
        process.stderr.write(
          `Phase 6.1 rehearsal INCOMPLETE (verdict=${result.verdict}, allPassed=false). Skipped required groups: ${skipDetail}\n`,
        );
        process.exitCode = 1;
      }
    }
  } else {
    const client = new Client({
      connectionString: opts.databaseUrl,
      ssl: resolveSslForUrl(opts.databaseUrl),
      application_name: "worker_identity_phase6_operator",
    });
    await client.connect();
    try {
      const admin =
        opts.mode === "apply" && opts.adminAppUserId
          ? await resolveActorRecord(client, "admin", opts.adminAppUserId, opts.adminAuthUserId)
          : null;
      const payload =
        opts.mode === "apply"
          ? await applyWorkerIdentityBackfill(client, {
              runLabel: opts.runLabel,
              actorUserId: admin?.app ?? null,
            })
          : await rollbackWorkerIdentityBackfill(client, opts.rollbackRunId);
      output = JSON.stringify(payload, null, 2);
    } finally {
      await client.end().catch(() => {});
    }
  }

  if (opts.outFile) {
    await writeFile(opts.outFile, `${output}\n`, "utf8");
  } else {
    process.stdout.write(`${output}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    process.stderr.write(`${err?.stack ?? err}\n`);
    process.exit(1);
  });
}
