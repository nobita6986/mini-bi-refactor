/**
 * Finance v2 Clean-Slate Reset — Isolated PostgreSQL 18 Rehearsal Harness.
 *
 * Usage:
 *   node scripts/finance-v2-reset-rehearsal.mjs
 *
 * Notes:
 *   - Intentionally named `*.mjs` (NOT `*.test.mjs`) so CI zero-orphan manifest
 *     discovery does not treat this standalone operator rehearsal harness as a CI unit shard.
 *   - Boots a fresh isolated PG18 cluster (`initdb` + `pg_ctl`), never touching Green or Production.
 *   - Verifies full sequence:
 *       1. Apply all supabase/migrations/*.sql
 *       2. Seed realistic Vendor + CTV ledgers, shared advances, reconciliations, evidence,
 *          governance, accounting period, catalog/portal/worker, attendance, document, recruitment,
 *          and salary-advance records
 *       3. Export pre-reset R2/vpsttt evidence manifest (staging + final object keys)
 *       4. Take `pg_dump --format=custom` and verify `pg_restore` into a fresh `restore_verify` DB
 *       5. Execute `scripts/finance-v2-clean-slate-reset.sql` via `psql -v ON_ERROR_STOP=1`
 *       6. Assert zeroed wiped tables, 100% preserved counts/digests, continuous document counters,
 *          and `tgenabled = 'O'` across all `vendor_finance_%` and `finance_%` triggers
 *       7. Execute fresh Vendor & CTV voucher writes post-reset and prove monotonic `VFIN-YYYY-NNNNNN`
 *          continuity & immutable trigger enforcement
 *       8. Execute simulated post-commit object storage cleanup strictly AFTER DB commit
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const RESET_SQL_PATH = path.join(ROOT, "scripts", "finance-v2-clean-slate-reset.sql");

let seq = 1;
function nextUuid() {
  return `99500000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `finv2_reset_${prefix}_${seq++}`;
}
function sha256(val) {
  return createHash("sha256").update(String(val), "utf8").digest("hex");
}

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
  assert.equal(
    result.status,
    0,
    `${path.basename(file)} failed (exit ${result.status}):\n${result.stderr || result.stdout}`,
  );
  return result;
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

async function connect(port, appName, database = "postgres") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
    application_name: appName,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

async function serviceRpc(client, fnName, args = [], casts = []) {
  const placeholders = args
    .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
    .join(", ");
  const sql = `select public.${fnName}(${placeholders}) as data`;
  await client.query("begin; set local statement_timeout = '15s'; set local role service_role");
  try {
    const res = await client.query(sql, args);
    await client.query("commit");
    return res.rows[0]?.data;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

async function seedPerson(client, { slug, displayName, deptId }) {
  const auth = nextUuid();
  const app = nextUuid();
  const personId = nextUuid();
  const empCode = `EMP-${slug.toUpperCase()}-${seq++}`;
  await client.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
    auth,
    `${slug}@hrpartner.local`,
  ]);
  await client.query(
    `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
     values ($1::uuid, $2::uuid, $3, true, true, 1)`,
    [app, auth, displayName],
  );
  if (deptId) {
    await client.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
       values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
      [personId, empCode, displayName],
    );
    await client.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed link')`,
      [app, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept')`,
      [personId, deptId],
    );
  }
  return { auth, app, name: displayName };
}

async function provisionPartner(client, owner, kind, code, displayName, taxType) {
  if (kind === "VENDOR") {
    await serviceRpc(
      client,
      "direct_entry_create_vendor",
      [owner.auth, owner.app, 0, code, displayName, "2025-01-01", `Create ${code}`, nextKey(`cr_${code}`), null, null, taxType],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text", "text", "text", "text"],
    );
  } else {
    await serviceRpc(
      client,
      "direct_entry_create_collaborator",
      [owner.auth, owner.app, 0, code, displayName, `Create ${code}`, nextKey(`cr_${code}`), null, null, taxType],
      ["uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text", "text"],
    );
  }
  const beg = await serviceRpc(
    client,
    "partner_account_provision_begin",
    [owner.auth, owner.app, kind, code, `Provision ${code}`, nextKey(`pb_${code}`)],
    ["uuid", "uuid", "text", "text", "text", "text"],
  );
  const authSub = nextUuid();
  await client.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
    authSub,
    `${kind.toLowerCase()}.${code.toLowerCase()}@hrpartner.vn`,
  ]);
  const fin = await serviceRpc(
    client,
    "partner_account_provision_finalize",
    [owner.auth, owner.app, kind, code, beg.intent_id, beg.intent_token, authSub, null, null, nextKey(`pf_${code}`)],
    ["uuid", "uuid", "text", "text", "uuid", "uuid", "uuid", "text", "timestamptz", "text"],
  );
  return {
    partner_kind: kind,
    partner_id: fin.partner_id,
    partner_account_id: fin.partner_account_id,
    auth_subject: authSub,
    app_user_id: fin.app_user_id,
    display_name: displayName,
  };
}

async function recordEntry(
  client,
  {
    actor,
    partnerKind = "VENDOR",
    partnerId,
    projectId,
    contractType,
    entryType,
    amountMinor,
    effectiveDate,
    dueDate = null,
    referenceDocumentNo = null,
    reason,
  },
) {
  const key = nextUuid();
  return serviceRpc(
    client,
    "vendor_finance_record_entry",
    [
      actor.auth,
      actor.app,
      partnerKind === "VENDOR" ? partnerId : null,
      projectId,
      contractType,
      entryType,
      String(amountMinor),
      effectiveDate,
      reason,
      key,
      sha256(JSON.stringify({ partnerKind, partnerId, projectId, contractType, entryType, amountMinor, effectiveDate, dueDate, referenceDocumentNo, reason, key })),
      partnerKind,
      partnerId,
      dueDate,
      referenceDocumentNo,
    ],
    ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"],
  );
}

async function queryCountsSnapshot(client) {
  const { rows } = await client.query(`
    SELECT 'vendor_finance_opening_batches' AS name, count(*)::integer AS cnt FROM public.vendor_finance_opening_batches
    UNION ALL SELECT 'vendor_finance_entries', count(*)::integer FROM public.vendor_finance_entries
    UNION ALL SELECT 'vendor_finance_shared_advance_movements', count(*)::integer FROM public.vendor_finance_shared_advance_movements
    UNION ALL SELECT 'vendor_finance_subledger_classifications', count(*)::integer FROM public.vendor_finance_subledger_classifications
    UNION ALL SELECT 'vendor_finance_reconciliations', count(*)::integer FROM public.vendor_finance_reconciliations
    UNION ALL SELECT 'vendor_finance_evidence', count(*)::integer FROM public.vendor_finance_evidence
    UNION ALL SELECT 'vendor_finance_audit_events_tx', count(*)::integer FROM public.vendor_finance_audit_events
      WHERE action NOT IN ('PROJECT_ACCOUNTANT_ASSIGNED','PROJECT_ACCOUNTANT_ENDED','PROJECT_VENDOR_LINK_UPDATED','GLOBAL_ROLE_ASSIGNED','GLOBAL_ROLE_ENDED','ACCOUNTING_PERIOD_CREATED','ACCOUNTING_PERIOD_CLOSED','ACCOUNTING_PERIOD_REOPENED')
    UNION ALL SELECT 'vendor_finance_audit_events_preserved', count(*)::integer FROM public.vendor_finance_audit_events
      WHERE action IN ('PROJECT_ACCOUNTANT_ASSIGNED','PROJECT_ACCOUNTANT_ENDED','PROJECT_VENDOR_LINK_UPDATED','GLOBAL_ROLE_ASSIGNED','GLOBAL_ROLE_ENDED','ACCOUNTING_PERIOD_CREATED','ACCOUNTING_PERIOD_CLOSED','ACCOUNTING_PERIOD_REOPENED')
    UNION ALL SELECT 'vendor_finance_idempotency_tx', count(*)::integer FROM public.vendor_finance_idempotency
      WHERE action NOT IN ('ASSIGN_PROJECT_ACCOUNTANT','END_PROJECT_ACCOUNTANT','SET_PROJECT_VENDOR_LINK','ASSIGN_GLOBAL_ROLE','END_GLOBAL_ROLE','CREATE_ACCOUNTING_PERIOD','CLOSE_ACCOUNTING_PERIOD','REOPEN_ACCOUNTING_PERIOD')
    UNION ALL SELECT 'vendor_finance_idempotency_preserved', count(*)::integer FROM public.vendor_finance_idempotency
      WHERE action IN ('ASSIGN_PROJECT_ACCOUNTANT','END_PROJECT_ACCOUNTANT','SET_PROJECT_VENDOR_LINK','ASSIGN_GLOBAL_ROLE','END_GLOBAL_ROLE','CREATE_ACCOUNTING_PERIOD','CLOSE_ACCOUNTING_PERIOD','REOPEN_ACCOUNTING_PERIOD')
    UNION ALL SELECT 'vendor_finance_document_counters', count(*)::integer FROM public.vendor_finance_document_counters
    UNION ALL SELECT 'vendor_finance_project_accountants', count(*)::integer FROM public.vendor_finance_project_accountants
    UNION ALL SELECT 'finance_accounting_periods', count(*)::integer FROM public.finance_accounting_periods
    UNION ALL SELECT 'vendors', count(*)::integer FROM public.vendors
    UNION ALL SELECT 'collaborators', count(*)::integer FROM public.collaborators
    UNION ALL SELECT 'direct_entry_vendor_revisions', count(*)::integer FROM public.direct_entry_vendor_revisions
    UNION ALL SELECT 'direct_entry_collaborator_revisions', count(*)::integer FROM public.direct_entry_collaborator_revisions
    UNION ALL SELECT 'direct_entry_app_users', count(*)::integer FROM public.direct_entry_app_users
    UNION ALL SELECT 'partner_code_registry', count(*)::integer FROM public.partner_code_registry
    UNION ALL SELECT 'partner_accounts', count(*)::integer FROM public.partner_accounts
    UNION ALL SELECT 'worker_accounts', count(*)::integer FROM public.worker_accounts
    UNION ALL SELECT 'direct_entry_projects', count(*)::integer FROM public.direct_entry_projects
    UNION ALL SELECT 'organization_department_memberships', count(*)::integer FROM public.organization_department_memberships
    UNION ALL SELECT 'authz_user_groups', count(*)::integer FROM public.authz_user_groups
    UNION ALL SELECT 'authz_user_group_members', count(*)::integer FROM public.authz_user_group_members
    UNION ALL SELECT 'direct_entries', count(*)::integer FROM public.direct_entries
    UNION ALL SELECT 'worker_attendance_events', count(*)::integer FROM public.worker_attendance_events
    UNION ALL SELECT 'direct_entry_document_objects', count(*)::integer FROM public.direct_entry_document_objects
    UNION ALL SELECT 'recruitment_project_briefs', count(*)::integer FROM public.recruitment_project_briefs
    UNION ALL SELECT 'salary_advance_requests', count(*)::integer FROM public.salary_advance_requests
  `);
  return Object.fromEntries(rows.map((r) => [r.name, r.cnt]));
}

function buildEvidenceStorageManifest(rows, environment = "preview") {
  return rows.map((row) => ({
    evidence_id: row.evidence_id,
    status: row.status,
    storage_key: row.storage_key,
    staged_object_key: `${environment}/staging/${row.storage_key}`,
    final_object_key: `${environment}/final/${row.storage_key}`,
  }));
}

async function runRehearsal() {
  const initdb = binary("initdb");
  const pgCtl = binary("pg_ctl");
  const psql = binary("psql");
  const pgDump = binary("pg_dump");
  const pgRestore = binary("pg_restore");
  assert.ok(initdb && pgCtl && psql && pgDump && pgRestore, "PostgreSQL 18 binaries (initdb, pg_ctl, psql, pg_dump, pg_restore) are required");

  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "fin-v2-reset-rehearsal-"));
  const pgData = path.join(tmpDir, "pgdata");
  const dumpPath = path.join(tmpDir, "pre_reset_backup.dump");
  const port = await freePort();
  let started = false;
  const clients = [];

  try {
    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "-E", "UTF8"], { ignoreOutput: true });
    runBin(pgCtl, ["-D", pgData, "-o", `-p ${port} -h 127.0.0.1 -k ""`, "-w", "start"], { ignoreOutput: true });
    started = true;

    const primaryUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const restoreUrl = `postgres://postgres@127.0.0.1:${port}/restore_verify`;

    const setup = await connect(port, "fin_v2_reset_rehearsal");
    clients.push(setup);

    // 1. Bootstrap Supabase roles + auth schema + apply all migrations
    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const migrationResult = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: primaryUrl, projectRef: "pg18rehearsal", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    const allMigs = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.equal(migrationResult.totalCount, allMigs.length);
    assert.equal(migrationResult.appliedCount, allMigs.length);

    // 2. Seed realistic users, org, governance, catalogs, portals, workers, attendance, docs, salary advances, and finance v2 data
    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    const { rows: grps } = await setup.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));
    const authToday = (await setup.query("select public.direct_entry_authorization_date()::text as today")).rows[0].today;

    const OWNER = await seedPerson(setup, { slug: "owner", displayName: "Rehearsal Owner", deptId: deptByKey.MANAGEMENT_BOD });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, OWNER.app],
    );

    const ACCT = await seedPerson(setup, { slug: "acct", displayName: "Rehearsal Accountant", deptId: deptByKey.ACCOUNTING });
    const kAcctMem = nextUuid();
    await serviceRpc(
      setup,
      "org_department_assign_accounting_member",
      [OWNER.auth, OWNER.app, ACCT.app, 0, authToday, "Assign acct", kAcctMem, sha256(kAcctMem)],
      ["uuid", "uuid", "uuid", "integer", "date", "text", "uuid", "text"],
    );

    const CASH_HOLDER = await seedPerson(setup, { slug: "cash", displayName: "Rehearsal Cash Holder", deptId: deptByKey.ACCOUNTING });
    const kCash = nextUuid();
    await serviceRpc(
      setup,
      "direct_entry_authz_assign_group_member_admin",
      [OWNER.auth, OWNER.app, CASH_HOLDER.app, grpByCode.VFIN_CASH_HOLDER, 1, "Assign cash", kCash, sha256(kCash)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );

    const PRJ_1 = "prj_rehearsal_01";
    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Rehearsal Project 01', true, 1)`,
      [PRJ_1],
    );

    const kPa = nextUuid();
    await serviceRpc(
      setup,
      "vendor_finance_assign_project_accountant_admin",
      [OWNER.auth, OWNER.app, PRJ_1, ACCT.app, 0, authToday, "Assign PA", kPa, sha256(kPa)],
      ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "uuid", "text"],
    );

    const VENDOR = await provisionPartner(setup, OWNER, "VENDOR", "VND_REH_01", "Vendor Rehearsal VAT", "VAT");
    const CTV = await provisionPartner(setup, OWNER, "COLLABORATOR", "CTV_REH_01", "CTV Rehearsal TNCN", "TNCN");

    // Seed non-finance operational modules (direct_entries, worker_accounts, attendance, documents, recruitment, salary_advance)
    const teamId = nextUuid();
    const recId = nextUuid();
    await setup.query(
      `insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'TEAM_REH', 'Team Rehearsal', true)`,
      [teamId],
    );
    await setup.query(
      `insert into public.recruiters (recruiter_id, display_name, active)
       values ($1::uuid, 'Recruiter Rehearsal', true)`,
      [recId],
    );
    await setup.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2025-01-01', true)`,
      [recId],
    );
    await setup.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2025-01-01', true)`,
      [recId, teamId],
    );

    let { rows: parkRows } = await setup.query(
      "select industrial_park_id::text from public.industrial_parks order by created_at asc limit 1",
    );
    let industrialParkId = parkRows[0]?.industrial_park_id;
    if (!industrialParkId) {
      const provId = nextUuid();
      industrialParkId = nextUuid();
      await setup.query(
        `insert into public.administrative_provinces (province_id, province_code, display_name, normalized_key)
         values ($1::uuid, 'PROV-REH', 'Tỉnh Rehearsal', 'tinh rehearsal')`,
        [provId],
      );
      await setup.query(
        `insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, normalized_key)
         values ($1::uuid, 'KCN-REH', $2::uuid, 'KCN Rehearsal', 'kcn rehearsal')`,
        [industrialParkId, provId],
      );
    }

    await setup.query("begin");
    await setup.query("set local recruitment_post.write_marker = 'on'");
    await setup.query(
      `insert into public.recruitment_project_briefs (
         brief_id, project_id, industrial_park_id, status, published_at, updated_at,
         created_by_app_user_id, updated_by_app_user_id,
         customer_name, job_description, shift_pattern, manager_name, manager_phone,
         gender_requirement, education_requirement, experience_required, accept_former_customer_workers,
         salary_advance_available, weekly_salary_available, ppe_provided,
         require_original_cccd_and_copy, require_certified_resume, require_health_certificate_within_6_months,
         require_photo_3x4, require_degree_or_certificate, require_social_insurance_book, require_other_documents
       ) values (
         $1::uuid, $2, $3::uuid, 'PUBLISHED', now(), now(), $4::uuid, $4::uuid,
         'Rehearsal Customer', 'Assembly line', 'DAY_ONLY', 'Manager Reh', '0900000001',
         'ANY', 'NONE', false, true, false, false, true,
         true, false, false, false, false, false, false
       )`,
      [nextUuid(), PRJ_1, industrialParkId, OWNER.app],
    );
    await setup.query("commit");

    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    await setup.query("begin");
    await setup.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
    await setup.query(
      "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
      [subId, OWNER.app],
    );
    await setup.query(
      `insert into public.direct_entries (
         entry_id, submission_id, candidate_id, created_by_user_id, project_id,
         first_work_date, employee_code, worker_details, recruiter_id, team_id, provider_type, labor_type
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '2026-11-01', 'hrp-2026-000001',
         '{"display_name":"Worker Rehearsal","date_of_birth":{"state":"unknown"},"national_id":{"state":"omitted"},"address":{"state":"unknown"},"phone":{"state":"unknown"}}'::jsonb,
         $6::uuid, $7::uuid, 'hrp', 'TEMPORARY')`,
      [entryId, subId, candId, OWNER.app, PRJ_1, recId, teamId],
    );
    await setup.query("commit");

    const workerUser = await seedPerson(setup, { slug: "worker1", displayName: "Worker Rehearsal", deptId: null });
    const workerAccountId = nextUuid();
    await setup.query(
      `insert into public.worker_accounts (worker_account_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id, display_name, account_state, activated_at)
       values ($1::uuid, '001095000001', '0001', 'nld_00000000000000000000000000000001', $2::uuid, 'Worker Rehearsal', 'ACTIVE', now())`,
      [workerAccountId, workerUser.app],
    );
    await setup.query(
      `insert into public.worker_attendance_events (
         event_id, worker_account_id, entry_id, employee_code_snapshot, project_id, project_version_snapshot,
         punch_type, shift_business_date, recorded_at, latitude, longitude, accuracy_meters, gps_captured_at,
         project_latitude_snapshot, project_longitude_snapshot, radius_meters_used, distance_meters_exact, client_request_id,
         request_fingerprint
       ) values ($1::uuid, $2::uuid, $3::uuid, 'hrp-2026-000001', $4, 1, 'CHECK_IN', '2026-11-02', now(),
         21.028511, 105.804817, 10.0, now(), 21.028511, 105.804817, 200, 0.0, $5::uuid, $6)`,
      [nextUuid(), workerAccountId, entryId, PRJ_1, nextUuid(), sha256("att_reh")],
    );

    const docId = nextUuid();
    await setup.query(
      `insert into public.direct_entry_document_versions (
         document_id, candidate_id, document_type, version, idempotency_key, checksum_sha256, size_bytes, mime_type,
         storage_key, upload_status, scan_status, created_by_user_id
       ) values ($1::uuid, $2::uuid, 'CCCD_FRONT', 1, 'doc-reh-1', $3, 1024, 'image/jpeg',
         $4, 'READY', 'CLEAN', $5::uuid)`,
      [docId, candId, sha256("doc"), `p1.6/${candId}/CCCD_FRONT/1/${nextUuid()}`, OWNER.app],
    );
    await setup.query(
      `insert into public.direct_entry_document_objects (document_id, checksum_sha256, size_bytes, mime_type)
       values ($1::uuid, $2, 1024, 'image/jpeg')`,
      [docId, sha256("doc")],
    );

    await setup.query("begin");
    await setup.query("set local salary_advance.write_marker = 'on'");
    await setup.query(
      `insert into public.salary_advance_requests (
         request_id, project_id, worker_entry_id, requested_amount_vnd, initial_content, created_by_user_id, last_actor_user_id
       ) values ($1::uuid, $2, $3::uuid, 500000, 'Seed salary advance', $4::uuid, $4::uuid)`,
      [nextUuid(), PRJ_1, entryId, OWNER.app],
    );
    await setup.query("commit");

    // Seed an accounting period (preserved by reset)
    const kPer = nextUuid();
    await serviceRpc(
      setup,
      "finance_create_accounting_period",
      [OWNER.auth, OWNER.app, "2026-10", "Kỳ 10/2026", "2026-10-01", "2026-10-31", kPer, sha256(kPer)],
      ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
    );

    // Seed 1 historical opening batch row (pre-v2 legacy record wiped by reset)
    await setup.query(
      `insert into public.vendor_finance_opening_batches (
         batch_id, cutoff_date, vendor_count, skipped_zero_count, total_payable_minor, total_advance_minor, net_balance_minor,
         reason, created_by_user_id, created_by_display_name_snapshot, idempotency_key, request_fingerprint,
         ledger_scope, contract_type
       ) values (
         $1::uuid, '2026-10-01', 1, 0, 1000000, 0, 1000000,
         'Legacy pre-v2 opening batch', $2::uuid, $3, $4::uuid, $5,
         'LEGACY_UNALLOCATED', 'UNCLASSIFIED'
       )`,
      [nextUuid(), OWNER.app, OWNER.name, nextUuid(), sha256("legacy_opening_batch")],
    );

    // Seed Vendor + CTV transactional finance records
    const vDebt = await recordEntry(setup, {
      actor: ACCT,
      partnerKind: "VENDOR",
      partnerId: VENDOR.partner_id,
      projectId: PRJ_1,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "5000000",
      effectiveDate: "2026-11-05",
      dueDate: "2026-11-20",
      reason: "Pre-reset Vendor debt",
    });
    const vPay = await recordEntry(setup, {
      actor: ACCT,
      partnerKind: "VENDOR",
      partnerId: VENDOR.partner_id,
      projectId: PRJ_1,
      contractType: "SEASONAL",
      entryType: "PAYMENT_RECORDED",
      amountMinor: "1500000",
      effectiveDate: "2026-11-10",
      reason: "Pre-reset Vendor payment",
    });
    const kRev = nextUuid();
    await serviceRpc(
      setup,
      "vendor_finance_reverse_entry",
      [ACCT.auth, ACCT.app, vPay.entry.entry_id, "2026-11-11", "Pre-reset reversal", kRev, sha256(kRev)],
      ["uuid", "uuid", "uuid", "date", "text", "uuid", "text"],
    );

    const kFundV = nextUuid();
    await serviceRpc(
      setup,
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, VENDOR.partner_id, "2000000", "2026-11-06", "Pre-reset Vendor advance", kFundV, sha256(kFundV), "VENDOR", VENDOR.partner_id],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );
    const kOffV = nextUuid();
    await serviceRpc(
      setup,
      "vendor_finance_apply_shared_advance_offset",
      [ACCT.auth, ACCT.app, VENDOR.partner_id, PRJ_1, "SEASONAL", "500000", "2026-11-12", "Pre-reset Vendor offset", kOffV, sha256(kOffV), "VENDOR", VENDOR.partner_id, null],
      ["uuid", "uuid", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "text"],
    );
    const kRefV = nextUuid();
    await serviceRpc(
      setup,
      "vendor_finance_record_vendor_refund",
      [CASH_HOLDER.auth, CASH_HOLDER.app, VENDOR.partner_id, "300000", "2026-11-13", "Pre-reset Vendor refund", kRefV, sha256(kRefV), "VENDOR", VENDOR.partner_id],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );

    await recordEntry(setup, {
      actor: ACCT,
      partnerKind: "COLLABORATOR",
      partnerId: CTV.partner_id,
      projectId: PRJ_1,
      contractType: "OFFICIAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "3000000",
      effectiveDate: "2026-11-08",
      dueDate: "2026-11-25",
      reason: "Pre-reset CTV debt",
    });
    const kFundC = nextUuid();
    await serviceRpc(
      setup,
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, CTV.partner_id, "1000000", "2026-11-09", "Pre-reset CTV advance", kFundC, sha256(kFundC), "COLLABORATOR", CTV.partner_id],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );
    const kSettleC = nextUuid();
    await serviceRpc(
      setup,
      "vendor_finance_record_payment_with_offset",
      [ACCT.auth, ACCT.app, CTV.partner_id, PRJ_1, "OFFICIAL", "500000", "400000", "2026-11-14", "Pre-reset CTV payment+offset", kSettleC, sha256(kSettleC), "COLLABORATOR", CTV.partner_id, null],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "text"],
    );
    const kRecC = nextUuid();
    const cRec = await serviceRpc(
      setup,
      "vendor_finance_create_reconciliation",
      [ACCT.auth, ACCT.app, CTV.partner_id, PRJ_1, ACCT.app, "OFFICIAL", "2026-11-15", "2100000", "Pre-reset CTV reconciliation", kRecC, sha256(kRecC), "COLLABORATOR", CTV.partner_id],
      ["uuid", "uuid", "text", "text", "uuid", "text", "date", "text", "text", "uuid", "text", "text", "text"],
    );

    // Seed evidence rows (READY on Vendor entry, RESERVED on CTV reconciliation)
    const kEv1 = nextUuid();
    const ev1 = await serviceRpc(
      setup,
      "vendor_finance_reserve_evidence",
      [ACCT.auth, ACCT.app, "ENTRY", vDebt.entry.entry_id, "image/jpeg", 2048, sha256("ev1"), 300, kEv1, sha256(kEv1)],
      ["uuid", "uuid", "text", "uuid", "text", "integer", "text", "integer", "uuid", "text"],
    );
    await serviceRpc(
      setup,
      "vendor_finance_complete_evidence",
      [ACCT.auth, ACCT.app, ev1.reservation.evidence_id, "READY", null],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    const kEv2 = nextUuid();
    await serviceRpc(
      setup,
      "vendor_finance_reserve_evidence",
      [ACCT.auth, ACCT.app, "RECONCILIATION", cRec.reconciliation.reconciliation_id, "image/png", 4096, sha256("ev2"), 300, kEv2, sha256(kEv2)],
      ["uuid", "uuid", "text", "uuid", "text", "integer", "text", "integer", "uuid", "text"],
    );

    // 3. Capture pre-reset snapshot, document counters, & export storage manifest
    const preCounts = await queryCountsSnapshot(setup);
    const { rows: preCounters } = await setup.query(
      "select doc_year, last_seq from public.vendor_finance_document_counters order by doc_year",
    );
    const { rows: preEvidenceRows } = await setup.query(
      "select evidence_id, status, storage_key from public.vendor_finance_evidence order by reserved_at asc, evidence_id asc",
    );
    const storageManifest = buildEvidenceStorageManifest(preEvidenceRows, "preview");
    assert.equal(storageManifest.length, 2, "must export 2 pre-reset evidence storage keys");

    const { rows: preDocs } = await setup.query(
      "select document_no from public.vendor_finance_entries order by document_no asc",
    );
    const maxPreDocNo = preDocs[preDocs.length - 1]?.document_no;
    assert.ok(maxPreDocNo, "pre-reset document_no must exist");

    // 4. Take pg_dump backup & verify pg_restore into a fresh scratch database BEFORE reset
    runBin(pgDump, ["--format=custom", "--no-owner", "--no-privileges", "--file", dumpPath, primaryUrl]);
    const dumpStats = await stat(dumpPath);
    assert.ok(dumpStats.size > 0, "pg_dump archive must be non-empty");

    await setup.query("create database restore_verify");
    runBin(pgRestore, ["--no-owner", "--no-privileges", "--exit-on-error", "--dbname", restoreUrl, dumpPath]);

    const restoreClient = await connect(port, "fin_v2_restore_verify", "restore_verify");
    clients.push(restoreClient);
    const restoreCounts = await queryCountsSnapshot(restoreClient);
    assert.deepEqual(restoreCounts, preCounts, "restored DB counts must match pre-reset primary DB 1:1");
    const { rows: restoreCounters } = await restoreClient.query(
      "select doc_year, last_seq from public.vendor_finance_document_counters order by doc_year",
    );
    assert.deepEqual(restoreCounters, preCounters, "restored document counters must match pre-reset DB");

    // 5. Execute scripts/finance-v2-clean-slate-reset.sql via psql (-v ON_ERROR_STOP=1)
    assert.ok((await readFile(RESET_SQL_PATH, "utf8")).includes("BEGIN;"));
    runBin(psql, [primaryUrl, "-v", "ON_ERROR_STOP=1", "-f", RESET_SQL_PATH]);

    // 6. Post-reset assertions: zeroed wiped tables, 100% preserved tables, continuous counters, triggers tgenabled='O'
    const postCounts = await queryCountsSnapshot(setup);
    for (const wipedKey of [
      "vendor_finance_opening_batches",
      "vendor_finance_entries",
      "vendor_finance_shared_advance_movements",
      "vendor_finance_subledger_classifications",
      "vendor_finance_reconciliations",
      "vendor_finance_evidence",
      "vendor_finance_audit_events_tx",
      "vendor_finance_idempotency_tx",
    ]) {
      assert.equal(postCounts[wipedKey], 0, `expected ${wipedKey} = 0 after reset`);
    }

    for (const preservedKey of [
      "vendor_finance_audit_events_preserved",
      "vendor_finance_idempotency_preserved",
      "vendor_finance_document_counters",
      "vendor_finance_project_accountants",
      "finance_accounting_periods",
      "vendors",
      "collaborators",
      "direct_entry_vendor_revisions",
      "direct_entry_collaborator_revisions",
      "direct_entry_app_users",
      "partner_code_registry",
      "partner_accounts",
      "worker_accounts",
      "direct_entry_projects",
      "organization_department_memberships",
      "authz_user_groups",
      "authz_user_group_members",
      "direct_entries",
      "worker_attendance_events",
      "direct_entry_document_objects",
      "recruitment_project_briefs",
      "salary_advance_requests",
    ]) {
      assert.equal(
        postCounts[preservedKey],
        preCounts[preservedKey],
        `preserved count mismatch for ${preservedKey}`,
      );
    }

    const { rows: postCounters } = await setup.query(
      "select doc_year, last_seq from public.vendor_finance_document_counters order by doc_year",
    );
    assert.deepEqual(postCounters, preCounters, "document counters must remain strictly unchanged");

    const { rows: disabledTriggers } = await setup.query(`
      select c.relname, t.tgname, t.tgenabled::text
        from pg_catalog.pg_trigger t
        join pg_catalog.pg_class c on c.oid = t.tgrelid
        join pg_catalog.pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and (c.relname like 'vendor_finance_%' or c.relname like 'finance_%')
         and not t.tgisinternal
         and t.tgenabled <> 'O'
    `);
    assert.equal(disabledTriggers.length, 0, "all finance triggers must have tgenabled = 'O'");

    // 7. Post-reset fresh Vendor & CTV voucher creation + counter continuity + immutability check
    const freshVendorVoucher = await recordEntry(setup, {
      actor: ACCT,
      partnerKind: "VENDOR",
      partnerId: VENDOR.partner_id,
      projectId: PRJ_1,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "2500000",
      effectiveDate: "2026-11-20",
      dueDate: "2026-12-05",
      reason: "Post-reset fresh Vendor voucher",
    });
    assert.equal(freshVendorVoucher.entry.vendor_sequence, 1);
    assert.equal(freshVendorVoucher.entry.balance_before_minor, "0");
    assert.equal(freshVendorVoucher.entry.balance_after_minor, "2500000");
    assert.equal(freshVendorVoucher.entry.tax_type, "VAT");

    const freshCtvVoucher = await recordEntry(setup, {
      actor: ACCT,
      partnerKind: "COLLABORATOR",
      partnerId: CTV.partner_id,
      projectId: PRJ_1,
      contractType: "OFFICIAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "1200000",
      effectiveDate: "2026-11-21",
      dueDate: "2026-12-06",
      reason: "Post-reset fresh CTV voucher",
    });
    assert.equal(freshCtvVoucher.entry.vendor_sequence, 1);
    assert.equal(freshCtvVoucher.entry.balance_before_minor, "0");
    assert.equal(freshCtvVoucher.entry.balance_after_minor, "1200000");
    assert.equal(freshCtvVoucher.entry.tax_type, "TNCN");

    assert.ok(
      freshVendorVoucher.entry.document_no > maxPreDocNo,
      `fresh Vendor document_no (${freshVendorVoucher.entry.document_no}) must be strictly > pre-reset max (${maxPreDocNo})`,
    );
    assert.ok(
      freshCtvVoucher.entry.document_no > freshVendorVoucher.entry.document_no,
      `fresh CTV document_no (${freshCtvVoucher.entry.document_no}) must advance monotonically after Vendor (${freshVendorVoucher.entry.document_no})`,
    );

    const { rows: finalCounters } = await setup.query(
      "select doc_year, last_seq from public.vendor_finance_document_counters order by doc_year",
    );
    assert.equal(
      BigInt(finalCounters[0].last_seq),
      BigInt(preCounters[0].last_seq) + 2n,
      "document counter must advance by +2 after 2 fresh post-reset vouchers",
    );

    // Confirm immutable trigger actively blocks DELETE on fresh post-reset entry
    let deleteBlocked = false;
    try {
      await setup.query("delete from public.vendor_finance_entries where entry_id = $1::uuid", [
        freshVendorVoucher.entry.entry_id,
      ]);
    } catch (err) {
      deleteBlocked = /VENDOR_FINANCE_IMMUTABLE_RECORD/.test(err.message);
    }
    assert.equal(deleteBlocked, true, "immutable trigger must block DELETE after reset");

    // 8. Post-commit storage cleanup simulation (runs strictly AFTER DB commit)
    const simulatedBucketKeys = new Set([
      ...storageManifest.map((item) => item.staged_object_key),
      ...storageManifest.map((item) => item.final_object_key),
      "preview/final/p1.6/preserved-worker-doc/CCCD_FRONT/1/00000000-0000-4000-8000-000000000099",
    ]);
    const deletedObjectKeys = [];
    for (const item of storageManifest) {
      for (const objKey of [item.staged_object_key, item.final_object_key]) {
        if (simulatedBucketKeys.delete(objKey)) {
          deletedObjectKeys.push(objKey);
        }
      }
    }
    assert.equal(deletedObjectKeys.length, storageManifest.length * 2);
    assert.equal(
      simulatedBucketKeys.has("preview/final/p1.6/preserved-worker-doc/CCCD_FRONT/1/00000000-0000-4000-8000-000000000099"),
      true,
      "non-vfin object keys in shared bucket must remain untouched",
    );

    const summary = {
      ok: true,
      migrations_applied: migrationResult.appliedCount,
      pg_dump_bytes: dumpStats.size,
      pg_restore_verified: true,
      counts_before_reset: preCounts,
      counts_after_reset: postCounts,
      document_counters_before_reset: preCounters,
      document_counters_after_reset: postCounters,
      document_counters_after_fresh_writes: finalCounters,
      max_pre_reset_document_no: maxPreDocNo,
      fresh_post_reset_vouchers: {
        vendor: {
          document_no: freshVendorVoucher.entry.document_no,
          partner_kind: freshVendorVoucher.entry.partner_kind,
          tax_type: freshVendorVoucher.entry.tax_type,
          vendor_sequence: freshVendorVoucher.entry.vendor_sequence,
          balance_after_minor: freshVendorVoucher.entry.balance_after_minor,
        },
        collaborator: {
          document_no: freshCtvVoucher.entry.document_no,
          partner_kind: freshCtvVoucher.entry.partner_kind,
          tax_type: freshCtvVoucher.entry.tax_type,
          vendor_sequence: freshCtvVoucher.entry.vendor_sequence,
          balance_after_minor: freshCtvVoucher.entry.balance_after_minor,
        },
      },
      disabled_triggers_after_reset: disabledTriggers.length,
      immutable_delete_blocked_post_reset: deleteBlocked,
      post_commit_deleted_storage_keys: deletedObjectKeys,
      non_vfin_bucket_keys_preserved: simulatedBucketKeys.size,
    };

    console.log(JSON.stringify(summary, null, 2));
  } finally {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: "ignore",
      });
    }
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

runRehearsal().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
