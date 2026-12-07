#!/usr/bin/env node
/**
 * R3 Worker Identity & Root-Profile Worker Portal Account — Migration + UAT Rehearsal CLI.
 *
 * Modes:
 *   1. Ephemeral local PG18 (`LC_COLLATE='C'`, `LC_CTYPE='C'`, full migrations, synthetic UAT cases):
 *      node scripts/worker-identity-r3-rehearsal.mjs --ephemeral [--json | --markdown] [--out <file>]
 *   2. Isolated UAT/staging PostgreSQL copy (read-only dry-run by default; --apply to execute):
 *      node scripts/worker-identity-r3-rehearsal.mjs --database-url <url> --confirm-isolated-copy [--apply] [--json | --markdown] [--out <file>]
 *
 * Security & Privacy:
 *   - Serialized JSON/Markdown reports contain ZERO raw 12-digit CCCDs, DOBs, phones, or raw display names.
 */
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";
import { buildSslOptions } from "./lib/supabase-tls.mjs";

const MIGRATION_DIR = path.join(process.cwd(), "supabase", "migrations");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function binary(name) {
  const binDir =
    process.env.P3_1_W02A_PG_BIN ??
    (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  const candidate = binDir
    ? path.join(binDir, `${name}${process.platform === "win32" ? ".exe" : ""}`)
    : name;
  const res = spawnSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true });
  return res.error ? null : candidate;
}

function runBin(file, args, { ignoreOutput = false } = {}) {
  const res = spawnSync(file, args, {
    encoding: "utf8",
    windowsHide: true,
    ...(ignoreOutput ? { stdio: "ignore" } : {}),
  });
  if (res.status !== 0) {
    throw new Error(`${path.basename(file)} failed (exit ${res.status}):\n${res.stderr || res.stdout}`);
  }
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

function assertPiiSafe(report) {
  const text = JSON.stringify(report);
  const rawCccd = text.match(/\b\d{12}\b/g);
  if (rawCccd) {
    throw new Error(`PII_LEAK_GUARD: raw 12-digit numeric token found in rehearsal report`);
  }
  const rawPhone = text.match(/\b0\d{9}\b/g);
  if (rawPhone) {
    throw new Error(`PII_LEAK_GUARD: raw phone token found in rehearsal report`);
  }
}

async function seedSyntheticUatDataset(client) {
  const ownerApp = "11110000-0000-4000-8000-000000000001";
  const ownerAuth = "11110000-0000-4000-8000-000000000002";
  const recId = "11110000-0000-4000-8000-000000000010";
  const teamId = "11110000-0000-4000-8000-000000000011";
  const prjA = "prj_r3_reh_a";

  await client.query("begin");
  try {
    await client.query(`insert into auth.users (id, email) values ($1::uuid, 'r3_owner@hrpartner.local') on conflict do nothing`, [ownerAuth]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, 'R3 Rehearsal Owner', true, true, 1) on conflict do nothing`,
      [ownerApp, ownerAuth],
    );
    await client.query(
      `insert into public.teams (team_id, code, display_name)
       values ($1::uuid, 'TEAM_R3_REH', 'Team R3 Rehearsal') on conflict do nothing`,
      [teamId],
    );
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name)
       values ($1::uuid, 'Recruiter R3') on conflict do nothing`,
      [recId],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from)
       values ($1::uuid, 'hrp', '2024-01-01') on conflict do nothing`,
      [recId],
    );
    await client.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from)
       values ($1::uuid, $2::uuid, '2024-01-01') on conflict do nothing`,
      [recId, teamId],
    );
    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Project R3 Rehearsal', true, 1) on conflict do nothing`,
      [prjA],
    );

    let empSeq = 1;
    const makeEntry = async ({ cccd, name, dob, gender, phone, address, issuedAt, issuedPlace, workerId, status = "ON" }) => {
      const candId = (await client.query("select gen_random_uuid() as id")).rows[0].id;
      const subId = (await client.query("select gen_random_uuid() as id")).rows[0].id;
      const entryId = (await client.query("select gen_random_uuid() as id")).rows[0].id;
      const empCode = `hrp-2026-${String(960000 + empSeq++)}`;
      const details = {
        display_name: name,
        national_id: cccd ? { state: "provided", value: cccd } : { state: "unknown" },
        date_of_birth: dob ? { state: "provided", value: dob } : { state: "unknown" },
        gender: gender ? { state: "provided", value: gender } : { state: "unknown" },
        phone: phone ? { state: "provided", value: phone } : { state: "unknown" },
        address: address ? { state: "provided", value: address } : { state: "unknown" },
        national_id_issued_at: issuedAt ? { state: "provided", value: issuedAt } : { state: "unknown" },
        national_id_issued_place: issuedPlace ? { state: "provided", value: issuedPlace } : { state: "unknown" },
      };
      await client.query("insert into public.direct_entry_candidates(candidate_id) values ($1::uuid)", [candId]);
      await client.query("insert into public.direct_entry_submissions(submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')", [subId, ownerApp]);
      await client.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type, version, worker_id
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '2026-10-01', $6, $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', 1, $10::uuid)`,
        [entryId, subId, candId, ownerApp, prjA, empCode, JSON.stringify(details), recId, teamId, workerId],
      );
      await client.query("update public.direct_entry_submissions set state = 'SUBMITTED', version = 2 where submission_id = $1::uuid", [subId]);
      const rsn = (await client.query("insert into public.direct_entry_restricted_reasons(actor_user_id, reason_text) values ($1::uuid, 'R3 seed') returning reason_id", [ownerApp])).rows[0].reason_id;
      await client.query(
        `insert into public.direct_entry_employment_status_events(entry_id, status, effective_date, version, actor_user_id, reason_id)
         values ($1::uuid, $2, '2026-10-01', 1, $3::uuid, $4::uuid)`,
        [entryId, status, ownerApp, rsn],
      );
      return entryId;
    };

    // 1) Mapped legacy account (worker_id NULL -> resolves uniquely to VERIFIED profile) + 2nd unlinked episode
    const wpMapped = (await client.query(
      `select (public.worker_identity_create_profile_guarded(
         'VERIFIED', 'Worker R3 Mapped', '008095000001', 'CCCD_12', '1995-05-05'::date, null, null, null,
         null, null, null, $1::uuid, 'BACKFILL_APPLY'
       ))->>'worker_id' as id`,
      [ownerApp],
    )).rows[0].id;
    const epMapped1 = await makeEntry({ cccd: "008095000001", name: "Worker R3 Mapped", dob: "05/05/1995", gender: "MALE", phone: "0988000001", address: "Ha Noi", issuedAt: "10/01/2021", issuedPlace: "Cục CSQLHC", workerId: wpMapped });
    await makeEntry({ cccd: "008095000001", name: "Worker R3 Mapped", dob: "1995-05-05", workerId: wpMapped });

    const authMapped = (await client.query("select gen_random_uuid() as id")).rows[0].id;
    const loginMapped = `nld_${"a".repeat(31)}1`;
    await client.query("insert into auth.users(id, email) values ($1::uuid, $2)", [authMapped, `${loginMapped}@hrpartner.vn`]);
    const appMapped = (await client.query("insert into public.direct_entry_app_users(auth_subject, display_name, enabled, authz_managed) values ($1::uuid, 'Worker R3 Mapped', true, true) returning app_user_id", [authMapped])).rows[0].app_user_id;
    const waMapped = (await client.query(
      `insert into public.worker_accounts (
         cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name, account_state, activated_at, worker_id
       ) values ('008095000001', '0001', $2, $1::uuid, 'Worker R3 Mapped', 'ACTIVE', now(), null) returning worker_account_id`,
      [appMapped, loginMapped],
    )).rows[0].worker_account_id;
    await client.query(
      `insert into public.worker_account_entry_links (worker_account_id, entry_id, link_state, verified_cccd_snapshot, verified_entry_version, verified_at, verified_by_app_user_id)
       values ($1::uuid, $2::uuid, 'VERIFIED', '008095000001', 1, now(), $3::uuid)`,
      [waMapped, epMapped1, ownerApp],
    );

    // 2) Missing-profile legacy account -> routes to MISSING_PROFILE review queue
    const authMiss = (await client.query("select gen_random_uuid() as id")).rows[0].id;
    const loginMiss = `nld_${"a".repeat(31)}2`;
    await client.query("insert into auth.users(id, email) values ($1::uuid, $2)", [authMiss, `${loginMiss}@hrpartner.vn`]);
    const appMiss = (await client.query("insert into public.direct_entry_app_users(auth_subject, display_name, enabled, authz_managed) values ($1::uuid, 'Worker R3 Missing', true, true) returning app_user_id", [authMiss])).rows[0].app_user_id;
    await client.query(
      `insert into public.worker_accounts (
         cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name, account_state, activated_at, worker_id
       ) values ('008095000002', '0002', $2, $1::uuid, 'Worker R3 Missing', 'ACTIVE', now(), null)`,
      [appMiss, loginMiss],
    );

    // 3) Profile with direct-cleared protected field (`address`) vs unfilled `phone`
    const wpProtected = (await client.query(
      `select (public.worker_identity_create_profile_guarded(
         'VERIFIED', 'Worker R3 Protected', '008095000003', 'CCCD_12', '1994-03-04'::date, 'FEMALE', null, 'Old Addr',
         null, null, null, $1::uuid, 'RECONCILE_MERGE'
       ))->>'worker_id' as id`,
      [ownerApp],
    )).rows[0].id;
    await makeEntry({ cccd: "008095000003", name: "Worker R3 Protected", dob: "04/03/1994", gender: "FEMALE", phone: "0988000003", address: "Should Stay Protected", workerId: wpProtected });
    // Clear address directly via INTAKE_UPDATE so backfill MUST NOT re-populate address, while phone SHOULD be backfilled
    await client.query(
      `update public.worker_profiles set address = null, version = version + 1 where worker_id = $1::uuid`,
      [wpProtected],
    );
    await client.query(
      `insert into public.worker_profile_revisions (
         worker_id, version, source_flow, actor_user_id, changed_fields, before_snapshot, after_snapshot
       ) values ($1::uuid, 2, 'INTAKE_UPDATE', $2::uuid, array['address'], '{"address":"Old Addr"}'::jsonb, '{"address":null}'::jsonb)`,
      [wpProtected, ownerApp],
    );

    await client.query("commit");
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

export async function runR3Rehearsal({ client, ephemeral = false, apply = false }) {
  if (ephemeral) {
    await seedSyntheticUatDataset(client);
  }

  await client.query("set local role service_role");
  const accountDryRun = (await client.query("select public.worker_account_backfill_worker_id_links(true) as res")).rows[0].res;
  const fieldDryRun = (await client.query("select public.worker_identity_backfill_profile_empty_fields(null, null, true) as res")).rows[0].res;
  await client.query("reset role");

  let accountApply = null;
  let accountRerun = null;
  let fieldApply = null;
  let fieldRerun = null;

  if (apply) {
    await client.query("begin");
    try {
      await client.query("set local role service_role");
      accountApply = (await client.query("select public.worker_account_backfill_worker_id_links(false) as res")).rows[0].res;
      fieldApply = (await client.query("select public.worker_identity_backfill_profile_empty_fields(null, null, false) as res")).rows[0].res;
      accountRerun = (await client.query("select public.worker_account_backfill_worker_id_links(false) as res")).rows[0].res;
      fieldRerun = (await client.query("select public.worker_identity_backfill_profile_empty_fields(null, null, false) as res")).rows[0].res;
      await client.query("commit");
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  }

  const { rows: [stats] } = await client.query(`
    select
      count(*) filter (where worker_id is not null)::integer as linked_accounts,
      count(*) filter (where worker_id is null)::integer as unlinked_accounts,
      (select count(*)::integer from public.worker_account_mapping_reviews where review_status = 'OPEN') as open_mapping_reviews
    from public.worker_accounts
  `);

  const report = {
    mode: ephemeral ? "ephemeral" : "isolated_copy",
    applied: apply,
    account_mapping: {
      dry_run: accountDryRun,
      ...(apply ? { apply: accountApply, idempotent_rerun: accountRerun } : {}),
    },
    empty_field_backfill: {
      dry_run: fieldDryRun,
      ...(apply ? { apply: fieldApply, idempotent_rerun: fieldRerun } : {}),
    },
    post_state: stats,
  };
  assertPiiSafe(report);
  return report;
}

function formatMarkdown(report) {
  const lines = [
    "# R3 Worker Identity & Root Account Rehearsal Report",
    `- Mode: \`${report.mode}\` (applied: \`${report.applied}\`)`,
    `- Account mapping dry-run: scanned=\`${report.account_mapping.dry_run.scanned_count}\`, mapped=\`${report.account_mapping.dry_run.mapped_count}\`, review_queue=\`${report.account_mapping.dry_run.review_queue_count}\``,
    `- Empty-field backfill dry-run: scanned=\`${report.empty_field_backfill.dry_run.scanned_count}\`, updated=\`${report.empty_field_backfill.dry_run.updated_count}\`, skipped=\`${report.empty_field_backfill.dry_run.skipped_count}\``,
  ];
  if (report.applied) {
    lines.push(
      `- Account mapping apply: mapped=\`${report.account_mapping.apply.mapped_count}\`, auto_links=\`${report.account_mapping.apply.auto_links_created_count}\`, rerun_mapped=\`${report.account_mapping.idempotent_rerun.mapped_count}\``,
      `- Empty-field backfill apply: updated=\`${report.empty_field_backfill.apply.updated_count}\`, rerun_updated=\`${report.empty_field_backfill.idempotent_rerun.updated_count}\``,
    );
  }
  lines.push(
    `- Post state: linked_accounts=\`${report.post_state.linked_accounts}\`, unlinked_accounts=\`${report.post_state.unlinked_accounts}\`, open_mapping_reviews=\`${report.post_state.open_mapping_reviews}\``,
  );
  return lines.join("\n") + "\n";
}

async function runEphemeral(apply) {
  const initdb = binary("initdb");
  const pgCtl = binary("pg_ctl");
  if (!initdb || !pgCtl) {
    throw new Error("PG18 binaries (initdb/pg_ctl) not found.");
  }
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-r3-reh-"));
  const pgData = path.join(tmpDir, "data");
  const pgLog = path.join(tmpDir, "pg.log");
  let started = false;
  let client = null;
  try {
    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"], { ignoreOutput: true });
    const port = await freePort();
    runBin(
      pgCtl,
      [
        "-D",
        pgData,
        "-l",
        pgLog,
        "-o",
        `-F -h 127.0.0.1 -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c deadlock_timeout=100ms -c log_min_messages=warning`,
        "-w",
        "start",
      ],
      { ignoreOutput: true },
    );
    started = true;

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    client = new Client({ connectionString: databaseUrl });
    await client.connect();
    await client.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "r3rh", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    return await runR3Rehearsal({ client, ephemeral: true, apply });
  } finally {
    if (client) await client.end().catch(() => {});
    if (started) runBin(pgCtl, ["-D", pgData, "-m", "immediate", "-w", "stop"], { ignoreOutput: true });
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function parseCli(argv) {
  const opts = { ephemeral: false, databaseUrl: null, confirmIsolatedCopy: false, apply: false, json: false, markdown: false, out: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--ephemeral") opts.ephemeral = true;
    else if (a === "--confirm-isolated-copy") opts.confirmIsolatedCopy = true;
    else if (a === "--apply") opts.apply = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--markdown") opts.markdown = true;
    else if (a === "--database-url") opts.databaseUrl = argv[++i];
    else if (a === "--out") opts.out = argv[++i];
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

async function main() {
  const opts = parseCli(process.argv.slice(2));
  let report;
  if (opts.ephemeral) {
    report = await runEphemeral(true);
  } else if (opts.databaseUrl && opts.confirmIsolatedCopy) {
    const client = new Client({ connectionString: opts.databaseUrl, ssl: buildSslOptions(opts.databaseUrl) });
    await client.connect();
    try {
      report = await runR3Rehearsal({ client, ephemeral: false, apply: opts.apply });
    } finally {
      await client.end().catch(() => {});
    }
  } else {
    throw new Error("Specify --ephemeral OR (--database-url <url> --confirm-isolated-copy).");
  }

  const output = opts.markdown ? formatMarkdown(report) : `${JSON.stringify(report, null, 2)}\n`;
  if (opts.out) await writeFile(opts.out, output, "utf8");
  process.stdout.write(output);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
