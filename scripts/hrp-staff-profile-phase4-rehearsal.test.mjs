/**
 * HRP Staff Profile Phase 4 — Read-Only Audit CLI, Dry-Run/Verified Backfill Tool,
 * PG18 Rehearsal (T0 UAT Baseline 59/69 & 58+1) & Full Lifecycle Matrix Suite.
 *
 * Pure ESM (runs under plain `node --test` against an ephemeral PG18 cluster, LC_COLLATE='C').
 *
 * Covers:
 *   1. T0 UAT Baseline Rehearsal (69 internal = 59 active linked [58 leave-date-only + 1 org-date-only]
 *      + 10 unlinked + 1 Vendor + 1 CTV + 2 Worker Portal):
 *      - `runHrpStaffProfileReadOnlyAudit` + CLI subprocess (missing URL fails cleanly without `.env*`,
 *        valid URL emits zero-PII JSON with exact baseline counts).
 *   2. `runHrpStaffProfileBackfill` dry-run mode (4 eligible + 1 external conflict + 1 duplicate employee_code
 *      conflict, 6 missing evidence): ZERO DB writes, exact counters, zero PII, CLI `--apply` without
 *      `--evidence-file` fails closed.
 *   3. `runHrpStaffProfileBackfill` verified apply mode (`59 -> 63` linked, `10 -> 6` unlinked):
 *      records `source_kind` provenance & audit events via authoritative DB RPCs, leaves all 6 unverified
 *      accounts untouched, leaves `leave_employee_profiles` untouched.
 *   4. Idempotent re-run of `--apply` with the exact same evidence file: 0 new writes (`63` stays `63`,
 *      `already_applied_count: 4`), plus `LINK_EXISTING` + idempotent replay check.
 *   5. Full Lifecycle Matrix via authoritative RPCs:
 *      (a) brand-new account + person,
 *      (b) old unlinked account (`UNLINKED_ACCOUNT`),
 *      (c) account swap (`account_link_history` = 2 rows, historical KPI & audit traceable),
 *      (d) resign (`INACTIVE`) and re-hire (`ACTIVE`) preserving same `person_id` & `employee_code`,
 *      (e) department transfer (`department_history` preserves both periods),
 *      (f) two concurrent Admin edits on `hrp_profile_update_fields_admin` with same `expected_version`
 *          (exact 1 succeeds, 1 fails `PT409 VERSION_CONFLICT`),
 *      (g) empty dates stay `NULL` (`BOTH_MISSING`),
 *      (h) Mobile DTO / RBAC / KPI / Leave balance parity intact.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

import { runHrpStaffProfileReadOnlyAudit } from "./hrp-staff-profile-audit-readonly.mjs";
import { runHrpStaffProfileBackfill } from "./hrp-staff-profile-backfill.mjs";
import { runMigrationApply } from "./lib/migration-validation.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const AUDIT_CLI = path.join(__dirname, "hrp-staff-profile-audit-readonly.mjs");
const BACKFILL_CLI = path.join(__dirname, "hrp-staff-profile-backfill.mjs");

const OWNER = {
  auth: "c8400000-0000-4000-8000-000000000001",
  app: "c8400000-0000-4000-8000-000000000002",
  email: "owner.hrp.p4@hrpartner.vn",
  name: "HRP Phase4 Owner",
};

let seq = 1;
let empSeq = 400001;
function nextUuid() {
  return `c8410000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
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
async function connect(port, appName = "hrp_p4_test") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database: "postgres",
    application_name: appName,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

function workerDetails(displayName) {
  return {
    display_name: displayName,
    date_of_birth: { state: "unknown" },
    national_id: { state: "unknown" },
    address: { state: "unknown" },
    phone: { state: "unknown" },
  };
}

describe("HRP Staff Profile Phase 4 — Audit CLI, Backfill Dry-Run/Apply, PG18 Rehearsal (59/69 & 58+1) & Lifecycle Matrix", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let databaseUrl = "";
  let started = false;
  let setup = null;

  let todayVn = "";
  let currentYear = 2026;
  let deptByKey = {};
  let grpByCode = {};

  let ownerPersonId = "";
  const linkedBaseline = [];
  const unlinkedBaseline = [];
  let vendorPartner = null;
  let ctvPartner = null;
  const workerPortalAccounts = [];
  let evidenceFilePath = "";

  async function roleRpcOn(client, role, fn, args, casts) {
    const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
    await client.query("begin");
    try {
      await client.query("set local statement_timeout = '15s'");
      await client.query(`set local role ${role}`);
      const { rows } = await client.query(`select public.${fn}(${placeholders}) as res`, args);
      await client.query("commit");
      return rows[0].res;
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  }
  async function serviceRpc(fn, args, casts) {
    return roleRpcOn(setup, "service_role", fn, args, casts);
  }
  async function tryServiceRpc(fn, args, casts) {
    try {
      return { ok: true, data: await serviceRpc(fn, args, casts) };
    } catch (err) {
      return { ok: false, code: err?.code ?? "ERR", message: err?.message ?? String(err) };
    }
  }

  async function seedInternalAccount(emailPrefix, displayName, { createdAt = null } = {}) {
    const authId = nextUuid();
    const appId = nextUuid();
    const email = `${emailPrefix}@hrpartner.vn`;
    await setup.query("insert into auth.users(id, email) values ($1::uuid, $2)", [authId, email]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version, created_at)
       values ($1::uuid, $2::uuid, $3, true, true, 1, coalesce($4::timestamptz, now()))`,
      [appId, authId, displayName, createdAt],
    );
    return { auth: authId, app: appId, email, loginId: emailPrefix.toLowerCase(), name: displayName };
  }

  async function seedPartnerAccount({ kind, code, displayName }) {
    const canonical = code.toLowerCase();
    const acc = await seedInternalAccount(canonical, displayName);
    if (kind === "VENDOR") {
      await setup.query(
        `insert into public.vendors (vendor_id, display_name, active, version) values ($1, $2, true, 1)`,
        [code, displayName],
      );
      await setup.query(
        `update public.partner_accounts
            set app_user_id = $1::uuid, username = $2, account_state = 'ACTIVE',
                activated_at = now(), must_change_password = false
          where vendor_id = $3`,
        [acc.app, canonical, code],
      );
    } else {
      await setup.query(
        `insert into public.collaborators (collaborator_id, display_name, active, version) values ($1, $2, true, 1)`,
        [code, displayName],
      );
      await setup.query(
        `update public.partner_accounts
            set app_user_id = $1::uuid, username = $2, account_state = 'ACTIVE',
                activated_at = now(), must_change_password = false
          where collaborator_id = $3`,
        [acc.app, canonical, code],
      );
    }
    return acc;
  }

  async function seedWorkerPortalAccount({ cccd, displayName }) {
    const loginCode = `nld_${sha256(`worker:${cccd}`).slice(0, 32)}`;
    const acc = await seedInternalAccount(loginCode, displayName);
    await setup.query(
      `insert into public.worker_accounts (
         cccd_normalized, cccd_last4, internal_login_code, app_user_id,
         display_name, account_state, activated_at
       ) values ($1, right($1, 4), $2, $3::uuid, $4, 'ACTIVE', now())`,
      [cccd, loginCode, acc.app, displayName],
    );
    return acc;
  }

  async function snapshotOrgAndLeaveTables() {
    const { rows } = await setup.query(`
      select
        (select count(*)::int from public.organization_persons) as persons_cnt,
        (select count(*)::int from public.organization_account_person_links) as links_cnt,
        (select count(*)::int from public.organization_department_audit_events) as audit_cnt,
        (select count(*)::int from public.leave_employee_profiles) as leave_profiles_cnt,
        (
          select coalesce(
            string_agg(
              app_user_id::text || ':' || employment_status || ':' || coalesce(work_start_date::text, 'NULL') || ':' || coalesce(official_effective_date::text, 'NULL'),
              '|' order by app_user_id
            ),
            ''
          )
          from public.leave_employee_profiles
        ) as leave_profiles_digest
    `);
    return rows[0];
  }

  async function snapshotLeaveLedgerTables() {
    const { rows } = await setup.query(`
      select
        (select count(*)::int from public.leave_lots) as lots_cnt,
        (select count(*)::int from public.leave_ledger_entries) as ledger_cnt,
        (select count(*)::int from public.leave_request_lot_allocations) as alloc_cnt
    `);
    return rows[0];
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "hrp-p4-rehearsal-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "pg.log");

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"], {
      ignoreOutput: true,
    });
    port = await freePort();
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
    databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;

    setup = await connect(port, "hrp_p4_setup");
    clients.push(setup);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "hrpp4", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });

    await setup.query("begin");
    try {
      const {
        rows: [dt],
      } = await setup.query(
        "select (now() at time zone 'Asia/Ho_Chi_Minh')::date::text as today_vn, extract(year from (now() at time zone 'Asia/Ho_Chi_Minh'))::int as yr",
      );
      todayVn = dt.today_vn;
      currentYear = dt.yr;

      const { rows: depts } = await setup.query(
        "select department_id::text, system_key from public.organization_departments where is_active = true",
      );
      deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
      const { rows: grps } = await setup.query(
        "select group_id::text, code from public.authz_user_groups where active = true",
      );
      grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

      // 1 of 59 active linked: OWNER has ONLY organization_persons.joined_on (leave work_start_date IS NULL) -> ONLY_JOINED_ON_SET = 1
      await setup.query("insert into auth.users(id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
      await setup.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [OWNER.app, OWNER.auth, OWNER.name],
      );
      ownerPersonId = nextUuid();
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, 'EMP-UAT-000', $2, '2025-01-01', 'ACTIVE', 1)`,
        [ownerPersonId, OWNER.name],
      );
      await setup.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed owner link')`,
        [OWNER.app, ownerPersonId],
      );
      await setup.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed owner dept')`,
        [ownerPersonId, deptByKey.MANAGEMENT_BOD],
      );
      await setup.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed HRP Phase4 Owner', true, 'PROTECTED_OWNER_ADMIN')`,
        [grpByCode.SYSTEM_ADMIN, OWNER.app],
      );
      await setup.query(
        `insert into public.leave_employee_profiles (app_user_id, employment_status, work_start_date, official_effective_date)
         values ($1::uuid, 'UNCONFIGURED', null, null)`,
        [OWNER.app],
      );
      linkedBaseline.push({ acc: OWNER, personId: ownerPersonId, code: "EMP-UAT-000" });

      // 58 of 59 active linked: ONLY leave_employee_profiles.work_start_date (organization_persons.joined_on IS NULL) -> ONLY_WORK_START_DATE_SET = 58
      const deptCycle = [
        deptByKey.RECRUITMENT,
        deptByKey.MARKETING,
        deptByKey.IT,
        deptByKey.ACCOUNTING,
      ];
      for (let i = 1; i <= 58; i += 1) {
        const idxStr = String(i).padStart(3, "0");
        const acc = await seedInternalAccount(`uat.staff.${idxStr}`, `UAT Staff ${idxStr}`);
        const personId = nextUuid();
        const code = `EMP-UAT-${idxStr}`;
        await setup.query(
          `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
           values ($1::uuid, $2, $3, null, 'ACTIVE', 1)`,
          [personId, code, acc.name],
        );
        await setup.query(
          `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2025-02-01T00:00:00Z', 'Seed UAT baseline link')`,
          [acc.app, personId],
        );
        await setup.query(
          `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2025-02-01T00:00:00Z', 'Seed UAT baseline dept')`,
          [personId, deptCycle[i % deptCycle.length]],
        );
        await setup.query(
          `insert into public.leave_employee_profiles (app_user_id, employment_status, work_start_date, official_effective_date)
           values ($1::uuid, 'OFFICIAL', '2025-02-01', '2025-04-01')`,
          [acc.app],
        );
        linkedBaseline.push({ acc, personId, code });
      }

      // 10 unlinked internal HRP accounts (69 internal total = 59 active linked + 10 unlinked)
      for (let i = 1; i <= 10; i += 1) {
        const idxStr = String(i).padStart(2, "0");
        const acc = await seedInternalAccount(`uat.unlinked.${idxStr}`, `UAT Unlinked ${idxStr}`, {
          createdAt: "2024-06-01T00:00:00Z",
        });
        unlinkedBaseline.push(acc);
      }

      // 2 Partner accounts (1 Vendor + 1 CTV) + 2 Worker Portal accounts (4 external total)
      vendorPartner = await seedPartnerAccount({
        kind: "VENDOR",
        code: "VND_P4_EXT",
        displayName: "Vendor External P4",
      });
      ctvPartner = await seedPartnerAccount({
        kind: "COLLABORATOR",
        code: "CTV_P4_EXT",
        displayName: "CTV External P4",
      });
      workerPortalAccounts.push(
        await seedWorkerPortalAccount({ cccd: "001095400001", displayName: "Worker Portal One P4" }),
        await seedWorkerPortalAccount({ cccd: "001095400002", displayName: "Worker Portal Two P4" }),
      );

      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }

    // Write verified evidence file for 4 of the 10 unlinked accounts + 2 deliberate conflicts
    const evidencePayload = {
      actor_auth_subject: OWNER.auth,
      actor_app_user_id: OWNER.app,
      links: [
        {
          app_user_id: unlinkedBaseline[0].app,
          action: "CREATE_AND_LINK",
          employee_code: "EMP-BF-001",
          full_name: "UAT Backfill One",
          department_id: deptByKey.RECRUITMENT,
          joined_on: "2025-03-01",
          source_kind: "BACKFILL_DATE_EVIDENCE",
          evidence_date: "2025-03-01",
          reason: "Verified HR contract record #BF-001",
          idempotency_key: "hrp-p4-bf-001",
        },
        {
          app_user_id: unlinkedBaseline[1].app,
          action: "CREATE_AND_LINK",
          employee_code: "EMP-BF-002",
          full_name: "UAT Backfill Two",
          department_id: deptByKey.MARKETING,
          joined_on: "2025-03-15",
          source_kind: "BACKFILL_DATE_EVIDENCE",
          evidence_date: "2025-03-15",
          reason: "Verified HR contract record #BF-002",
          idempotency_key: "hrp-p4-bf-002",
        },
        {
          app_user_id: unlinkedBaseline[2].app,
          action: "CREATE_AND_LINK",
          employee_code: "EMP-BF-003",
          full_name: "UAT Backfill Three",
          department_id: deptByKey.IT,
          joined_on: null,
          source_kind: "BACKFILL_CURRENT_STATE_ONLY",
          reason: "Verified active IT roster without joined_on date",
          idempotency_key: "hrp-p4-bf-003",
        },
        {
          app_user_id: unlinkedBaseline[3].app,
          action: "CREATE_AND_LINK",
          employee_code: "EMP-BF-004",
          full_name: "UAT Backfill Four",
          department_id: deptByKey.ACCOUNTING,
          joined_on: null,
          source_kind: "BACKFILL_CURRENT_STATE_ONLY",
          reason: "Verified active Accounting roster without joined_on date",
          idempotency_key: "hrp-p4-bf-004",
        },
        // Conflict #1: External partner account MUST be rejected cleanly
        {
          app_user_id: vendorPartner.app,
          action: "CREATE_AND_LINK",
          employee_code: "EMP-BF-EXT",
          full_name: "Should Never Link Vendor",
          department_id: deptByKey.RECRUITMENT,
          source_kind: "BACKFILL_CURRENT_STATE_ONLY",
          reason: "Negative test external partner account",
          idempotency_key: "hrp-p4-bf-ext",
        },
        // Conflict #2: Duplicate employee_code colliding with existing DB person EMP-UAT-001
        {
          app_user_id: linkedBaseline[1].acc.app,
          action: "CREATE_AND_LINK",
          employee_code: "EMP-UAT-001",
          full_name: "Duplicate Employee Code Test",
          department_id: deptByKey.RECRUITMENT,
          source_kind: "BACKFILL_CURRENT_STATE_ONLY",
          reason: "Negative test duplicate employee code",
          idempotency_key: "hrp-p4-bf-dupcode",
        },
      ],
    };
    evidenceFilePath = path.join(tmpDir, "verified-evidence.json");
    await writeFile(evidenceFilePath, JSON.stringify(evidencePayload, null, 2), "utf8");
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
      await assert.rejects(() => access(tmpDir), "Temp PG18 directory must be removed cleanly");
    }
  });

  it("1. Read-Only Audit CLI returns exact T0 UAT baseline counts (59/69 & 58+1), zero PII, and fails cleanly without DB URL", async () => {
    const audit = await runHrpStaffProfileReadOnlyAudit(setup);
    assert.equal(audit.read_only_verified, true);
    assert.equal(audit.query_count, 16);
    assert.equal(audit.schema_migrations.ledger_present, false);
    assert.equal(audit.schema_migrations.public_ledger_present, true);
    assert.ok(audit.schema_migrations.public_applied_count >= 304);

    assert.deepEqual(audit.summary.accounts_by_category, {
      INTERNAL_LINKED: 59,
      INTERNAL_UNLINKED: 10,
      PARTNER_VENDOR: 1,
      PARTNER_COLLABORATOR: 1,
      WORKER_ACCOUNT: 2,
    });
    assert.equal(audit.summary.internal_candidate_accounts_total, 69);
    assert.equal(audit.summary.external_accounts_total, 4);
    assert.equal(audit.summary.external_accounts_with_active_person_link, 0);
    assert.equal(audit.summary.date_sync_by_state.ONLY_WORK_START_DATE_SET, 58);
    assert.equal(audit.summary.date_sync_by_state.ONLY_JOINED_ON_SET, 1);

    // Zero-PII check across entire audit report
    const serialized = JSON.stringify(audit);
    assert.ok(!serialized.includes("@hrpartner.vn"), "Audit JSON must never contain emails");
    assert.ok(!serialized.includes("UAT Staff"), "Audit JSON must never contain person names");
    assert.ok(!serialized.includes("001095400001"), "Audit JSON must never contain CCCDs");

    // CLI subprocess: fails non-zero cleanly without DATABASE_URL / --database-url (never reads .env)
    const noUrlEnv = { ...process.env };
    delete noUrlEnv.DATABASE_URL;
    const missingUrlRes = spawnSync(process.execPath, [AUDIT_CLI], {
      encoding: "utf8",
      env: noUrlEnv,
      windowsHide: true,
    });
    assert.notEqual(missingUrlRes.status, 0);
    assert.match(missingUrlRes.stderr, /Missing database URL/i);

    // CLI subprocess: succeeds with --database-url and emits identical counts
    const cliRes = spawnSync(process.execPath, [AUDIT_CLI, "--database-url", databaseUrl], {
      encoding: "utf8",
      env: noUrlEnv,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
    });
    assert.equal(cliRes.status, 0, cliRes.stderr);
    const cliParsed = JSON.parse(cliRes.stdout);
    assert.equal(cliParsed.read_only_verified, true);
    assert.equal(cliParsed.summary.accounts_by_category.INTERNAL_LINKED, 59);
    assert.equal(cliParsed.summary.accounts_by_category.INTERNAL_UNLINKED, 10);
    assert.equal(cliParsed.summary.date_sync_by_state.ONLY_WORK_START_DATE_SET, 58);
    assert.equal(cliParsed.summary.date_sync_by_state.ONLY_JOINED_ON_SET, 1);
  });

  it("2. Backfill dry-run makes ZERO DB writes, reports exact counts (4 eligible, 6 missing, 2 conflicts, 4 external), and --apply without --evidence-file fails closed", async () => {
    const snapBefore = await snapshotOrgAndLeaveTables();

    // Direct API: apply=true without evidence fails closed
    await assert.rejects(
      () => runHrpStaffProfileBackfill(setup, { apply: true }),
      /BACKFILL_APPLY_REQUIRES_EVIDENCE_FILE/,
    );

    // CLI subprocess: --apply without --evidence-file fails closed
    const noEvRes = spawnSync(process.execPath, [BACKFILL_CLI, "--database-url", databaseUrl, "--apply"], {
      encoding: "utf8",
      windowsHide: true,
    });
    assert.notEqual(noEvRes.status, 0);
    assert.match(noEvRes.stderr, /BACKFILL_APPLY_REQUIRES_EVIDENCE_FILE/);

    // Dry-run with verified evidence file (default apply: false)
    const dryRun = await runHrpStaffProfileBackfill(setup, { evidenceFile: evidenceFilePath });
    assert.equal(dryRun.mode, "dry_run");
    assert.equal(dryRun.writes_executed, 0);
    assert.equal(dryRun.after, null);

    const s = dryRun.summary;
    assert.equal(s.internal_candidate_accounts_total, 69);
    assert.equal(s.already_linked_count, 59);
    assert.equal(s.unlinked_candidate_accounts_count, 10);
    assert.equal(s.external_accounts_excluded_count, 4);
    assert.equal(s.eligible_to_apply_count, 4);
    assert.equal(s.already_applied_count, 0);
    assert.equal(s.missing_evidence_skipped_count, 6);
    assert.equal(s.duplicate_or_conflict_count, 2);
    assert.deepEqual(s.date_review_counts, {
      dates_match: 0,
      only_leave_date: 58,
      only_org_date: 1,
      dates_mismatch: 0,
      both_dates_null: 0,
      no_leave_profile: 0,
    });
    assert.deepEqual(s.skipped_rows_by_reason, {
      EXTERNAL_ACCOUNT_EXCLUDED: 1,
      DUPLICATE_EMPLOYEE_CODE_IN_DB: 1,
      MISSING_VERIFIED_EVIDENCE: 6,
    });

    // Zero PII in dry-run JSON
    const serialized = JSON.stringify(dryRun);
    assert.ok(!serialized.includes("@hrpartner.vn"));
    assert.ok(!serialized.includes("UAT Backfill One"));
    assert.ok(!serialized.includes("EMP-BF-001"));

    // Prove ZERO DB writes occurred
    const snapAfter = await snapshotOrgAndLeaveTables();
    assert.deepEqual(snapAfter, snapBefore);
  });

  it("3 & 4. Backfill verified apply links exactly 4 accounts (59 -> 63), records provenance & audit, leaves 6 unverified + leave profiles untouched, and re-run is 100% idempotent", async () => {
    const snapBefore = await snapshotOrgAndLeaveTables();

    const run1 = await runHrpStaffProfileBackfill(setup, {
      apply: true,
      evidenceFile: evidenceFilePath,
    });
    assert.equal(run1.mode, "apply");
    assert.equal(run1.writes_executed, 4);
    assert.equal(run1.summary.applied_count, 4);
    assert.equal(run1.summary.created_and_linked_count, 4);
    assert.equal(run1.summary.already_applied_count, 0);
    assert.equal(run1.summary.missing_evidence_skipped_count, 6);
    assert.equal(run1.summary.duplicate_or_conflict_count, 2);

    assert.equal(run1.before.summary.accounts_by_category.INTERNAL_LINKED, 59);
    assert.equal(run1.before.summary.accounts_by_category.INTERNAL_UNLINKED, 10);
    assert.equal(run1.after.summary.accounts_by_category.INTERNAL_LINKED, 63);
    assert.equal(run1.after.summary.accounts_by_category.INTERNAL_UNLINKED, 6);
    assert.equal(run1.after.summary.external_accounts_with_active_person_link, 0);

    // Verify source_kind provenance & audit events recorded through authoritative DB RPCs
    const { rows: auditRows } = await setup.query(
      `select p.employee_code, p.joined_on::text as joined_on, l.reason as link_reason, a.action, a.reason as audit_reason
         from public.organization_persons p
         join public.organization_account_person_links l on l.person_id = p.person_id and l.ended_at is null
         join public.organization_department_audit_events a on a.target_person_id = p.person_id and a.action = 'PERSON_CREATED'
        where p.employee_code in ('EMP-BF-001', 'EMP-BF-002', 'EMP-BF-003', 'EMP-BF-004')
        order by p.employee_code`,
    );
    assert.equal(auditRows.length, 4);
    assert.equal(auditRows[0].joined_on, "2025-03-01");
    assert.match(auditRows[0].link_reason, /^\[source_kind=BACKFILL_DATE_EVIDENCE;evidence_date=2025-03-01\]/);
    assert.match(auditRows[0].audit_reason, /^\[source_kind=BACKFILL_DATE_EVIDENCE;evidence_date=2025-03-01\]/);
    assert.equal(auditRows[2].joined_on, null, "BACKFILL_CURRENT_STATE_ONLY without joined_on must keep NULL");
    assert.match(auditRows[2].link_reason, /^\[source_kind=BACKFILL_CURRENT_STATE_ONLY\]/);

    // Verify all 6 unverified accounts (U4..U9) remain strictly unlinked
    const unverifiedIds = unlinkedBaseline.slice(4).map((a) => a.app);
    const {
      rows: [unverifiedCheck],
    } = await setup.query(
      `select count(*)::int as cnt
         from public.organization_account_person_links
        where app_user_id = any($1::uuid[])`,
      [unverifiedIds],
    );
    assert.equal(unverifiedCheck.cnt, 0);

    // Verify leave_employee_profiles untouched
    const snapAfterRun1 = await snapshotOrgAndLeaveTables();
    assert.equal(snapAfterRun1.leave_profiles_cnt, snapBefore.leave_profiles_cnt);
    assert.equal(snapAfterRun1.leave_profiles_digest, snapBefore.leave_profiles_digest);

    // Re-run #2 with EXACT SAME evidence file -> 100% idempotent (0 writes, 63 stays 63)
    const run2 = await runHrpStaffProfileBackfill(setup, {
      apply: true,
      evidenceFile: evidenceFilePath,
    });
    assert.equal(run2.mode, "apply");
    assert.equal(run2.writes_executed, 0);
    assert.equal(run2.summary.applied_count, 0);
    assert.equal(run2.summary.already_applied_count, 4);
    assert.equal(run2.before.summary.accounts_by_category.INTERNAL_LINKED, 63);
    assert.equal(run2.after.summary.accounts_by_category.INTERNAL_LINKED, 63);
    assert.equal(run2.after.summary.accounts_by_category.INTERNAL_UNLINKED, 6);

    const snapAfterRun2 = await snapshotOrgAndLeaveTables();
    assert.deepEqual(snapAfterRun2, snapAfterRun1, "Idempotent re-run must leave DB state 100% identical");

    // Also verify LINK_EXISTING + idempotent replay on an existing unlinked PERSON_ONLY record
    const existingPersonRes = await serviceRpc(
      "org_department_create_person_admin",
      [
        OWNER.auth,
        OWNER.app,
        "EMP-BF-EXIST-01",
        "Preexisting Person Only",
        null,
        deptByKey.RECRUITMENT,
        null,
        null,
        null,
        "Seed person-only for LINK_EXISTING test",
        nextUuid(),
        sha256("seed:person-only:1"),
      ],
      ["uuid", "uuid", "text", "text", "date", "uuid", "uuid", "integer", "uuid", "text", "uuid", "text"],
    );
    const existingPersonId = existingPersonRes.person.person_id;
    const linkExistingEv = {
      actor_auth_subject: OWNER.auth,
      actor_app_user_id: OWNER.app,
      links: [
        {
          app_user_id: unlinkedBaseline[4].app,
          action: "LINK_EXISTING",
          existing_person_id: existingPersonId,
          source_kind: "BACKFILL_CURRENT_STATE_ONLY",
          reason: "Verified match to preexisting org person",
          idempotency_key: "hrp-p4-link-existing-1",
        },
      ],
    };
    const linkRun1 = await runHrpStaffProfileBackfill(setup, { apply: true, evidence: linkExistingEv });
    assert.equal(linkRun1.summary.applied_count, 1);
    assert.equal(linkRun1.summary.linked_existing_count, 1);
    assert.equal(linkRun1.after.summary.accounts_by_category.INTERNAL_LINKED, 64);

    const linkRun2 = await runHrpStaffProfileBackfill(setup, { apply: true, evidence: linkExistingEv });
    assert.equal(linkRun2.writes_executed, 0);
    assert.equal(linkRun2.summary.applied_count, 0);
    assert.equal(linkRun2.summary.already_applied_count, 1);
    assert.equal(linkRun2.after.summary.accounts_by_category.INTERNAL_LINKED, 64);
  });

  it("5. Full Lifecycle Matrix: (a) brand-new, (b) unlinked, (c) account swap + KPI/audit traceability, (d) resign/re-hire, (e) dept transfer, (f) concurrent OCC 409, (g) empty dates NULL, (h) Mobile DTO / RBAC / KPI / Leave parity", async () => {
    // Seed project, team, and recruiter authz group for KPI & Mobile parity checks
    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ('PRJ-P4-LIFE', 'Du an P4 Lifecycle', true, 1)`,
    );
    const teamId = nextUuid();
    await setup.query(
      `insert into public.teams (team_id, code, display_name, active, version)
       values ($1::uuid, 'TEAM_P4_LIFE', 'Team P4 Lifecycle', true, 1)`,
      [teamId],
    );
    const recGroupId = nextUuid();
    await setup.query(
      `insert into public.authz_user_groups (group_id, code, name, department_id, active)
       values ($1::uuid, 'P4_LIFE_REC', 'P4 Lifecycle Recruiter', $2::uuid, true)`,
      [recGroupId, deptByKey.RECRUITMENT],
    );
    await setup.query(
      `insert into public.authz_user_group_capabilities (group_id, capability)
       values ($1::uuid, 'entry_own')`,
      [recGroupId],
    );

    // (a) Brand-new account + person (with joined_on = NULL to also verify (g) empty dates stay NULL)
    const oldAcc = await seedInternalAccount("life.swap.old", "Lifecycle Staff Original", {
      createdAt: "2023-05-01T00:00:00Z",
    });
    const newAcc = await seedInternalAccount("life.swap.new", "Lifecycle Staff New Login", {
      createdAt: "2024-05-01T00:00:00Z",
    });
    for (const acc of [oldAcc, newAcc]) {
      await setup.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, assigned_by_app_user_id)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed lifecycle recruiter group', $3::uuid)`,
        [recGroupId, acc.app, OWNER.app],
      );
    }

    const recruiterId = nextUuid();
    await setup.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, personnel_position, active, version)
       values ($1::uuid, 'Lifecycle Staff Original', 'REC-LIFE-01', 'STAFF', true, 1)`,
      [recruiterId],
    );
    await setup.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2025-01-01', true)`,
      [recruiterId],
    );
    await setup.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2025-01-01', true)`,
      [recruiterId, teamId],
    );
    await setup.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current, suspended_by_account_disable)
       values ($1::uuid, $2::uuid, true, '2025-01-01', true, false)`,
      [oldAcc.app, recruiterId],
    );

    const createRes = await serviceRpc(
      "org_department_create_person_admin",
      [
        OWNER.auth,
        OWNER.app,
        "EMP-LIFE-001",
        "Lifecycle Staff Original",
        null, // (g) empty joined_on stays NULL
        deptByKey.RECRUITMENT,
        oldAcc.app,
        1,
        recruiterId,
        "Create brand-new lifecycle staff",
        nextUuid(),
        sha256("life:create:1"),
      ],
      ["uuid", "uuid", "text", "text", "date", "uuid", "uuid", "integer", "uuid", "text", "uuid", "text"],
    );
    const lifePersonId = createRes.person.person_id;

    // Seed 1 confirmed direct entry credited to recruiterId in current VN month (single tx for deferred trigger)
    const entryId = nextUuid();
    const subId = nextUuid();
    const candId = nextUuid();
    const yr = todayVn.slice(0, 4);
    await setup.query("begin");
    try {
      await setup.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await setup.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at, version)
         values ($1::uuid, $2::uuid, 'DRAFT', null, 1)`,
        [subId, oldAcc.app],
      );
      await setup.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, collaborator_id,
           labor_type, intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, 'PRJ-P4-LIFE', $5::date,
           $6, $7::jsonb, $8::uuid, $9::uuid, 'hrp', null,
           'TEMPORARY', 'CONFIRMED', ($5::text || 'T04:00:00Z')::timestamptz, false
         )`,
        [entryId, subId, candId, oldAcc.app, todayVn, `hrp-${yr}-${String(empSeq++).padStart(6, "0")}`, JSON.stringify(workerDetails("Worker Life 1")), recruiterId, teamId],
      );
      await setup.query(
        `update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid`,
        [subId],
      );
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }

    // (a) & (g) Verify brand-new LINKED profile + BOTH_MISSING empty dates (NEVER created_at)
    const selfProfileOld = await serviceRpc(
      "hrp_profile_get_me",
      [oldAcc.auth, oldAcc.app, null, null, null],
      ["uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(selfProfileOld.profile_state, "LINKED");
    assert.equal(selfProfileOld.viewer_mode, "SELF");
    assert.equal(selfProfileOld.can_edit_fields, true);
    assert.equal(selfProfileOld.person.person_id, lifePersonId);
    assert.equal(selfProfileOld.employment_dates.org_joined_on, null);
    assert.equal(selfProfileOld.employment_dates.leave_work_start_date, null);
    assert.equal(selfProfileOld.employment_dates.date_sync_status, "BOTH_MISSING");
    assert.equal(selfProfileOld.recruitment_kpi.hired_confirmed_count, 1);

    // (b) Old unlinked account (`UNLINKED_ACCOUNT` state)
    const unlinkedMe = await serviceRpc(
      "hrp_profile_get_me",
      [unlinkedBaseline[9].auth, unlinkedBaseline[9].app, null, null, null],
      ["uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(unlinkedMe.profile_state, "UNLINKED_ACCOUNT");
    assert.equal(unlinkedMe.person, null);
    assert.equal(unlinkedMe.can_edit_fields, false);
    assert.ok(typeof unlinkedMe.guidance === "string" && unlinkedMe.guidance.length > 10);

    // (c) Account swap: end active team membership & old recruiter link -> unlink oldAcc -> attach recruiter link to newAcc -> link newAcc
    await setup.query(
      `update public.recruiter_team_memberships
          set is_current = false, valid_to = $2::date
        where recruiter_id = $1::uuid and is_current = true`,
      [recruiterId, todayVn],
    );
    await setup.query(
      `update public.direct_entry_app_user_recruiter_links
          set is_current = false, valid_to = $2::date
        where app_user_id = $1::uuid and is_current = true`,
      [oldAcc.app, todayVn],
    );
    const {
      rows: [oldLinkState],
    } = await setup.query(
      `select l.link_id::text, u.version::int as acc_ver, p.version::int as per_ver
         from public.organization_account_person_links l
         join public.direct_entry_app_users u on u.app_user_id = l.app_user_id
         join public.organization_persons p on p.person_id = l.person_id
        where l.person_id = $1::uuid and l.ended_at is null`,
      [lifePersonId],
    );
    await serviceRpc(
      "org_department_unlink_account_person_admin",
      [
        OWNER.auth,
        OWNER.app,
        oldAcc.app,
        oldLinkState.acc_ver,
        oldLinkState.per_ver,
        oldLinkState.link_id,
        "Swap account: close old login",
        nextUuid(),
        sha256("life:unlink:old"),
      ],
      ["uuid", "uuid", "uuid", "integer", "integer", "uuid", "text", "uuid", "text"],
    );
    await setup.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current, suspended_by_account_disable)
       values ($1::uuid, $2::uuid, true, $3::date, true, false)`,
      [newAcc.app, recruiterId, todayVn],
    );
    const {
      rows: [preNewLink],
    } = await setup.query(
      `select (select version::int from public.direct_entry_app_users where app_user_id = $1::uuid) as acc_ver,
              (select version::int from public.organization_persons where person_id = $2::uuid) as per_ver`,
      [newAcc.app, lifePersonId],
    );
    await serviceRpc(
      "org_department_link_account_person_admin",
      [
        OWNER.auth,
        OWNER.app,
        newAcc.app,
        lifePersonId,
        preNewLink.acc_ver,
        preNewLink.per_ver,
        recruiterId,
        "Swap account: attach new login",
        nextUuid(),
        sha256("life:link:new"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "integer", "integer", "uuid", "text", "uuid", "text"],
    );

    const afterSwapAdmin = await serviceRpc(
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, lifePersonId, null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(afterSwapAdmin.account_link_history.length, 2);
    assert.equal(afterSwapAdmin.account_link_history.filter((l) => l.is_active).length, 1);
    assert.equal(afterSwapAdmin.account_link_history.filter((l) => !l.is_active).length, 1);
    assert.equal(afterSwapAdmin.account.app_user_id, newAcc.app);
    assert.equal(afterSwapAdmin.recruitment_kpi.hired_confirmed_count, 1);
    assert.ok(afterSwapAdmin.audit_history.length >= 3);

    // (d) Resign (INACTIVE) and Re-hire (ACTIVE) preserving exact same person_id & employee_code
    const {
      rows: [verBeforeResign],
    } = await setup.query("select version::int from public.organization_persons where person_id = $1::uuid", [
      lifePersonId,
    ]);
    await serviceRpc(
      "org_department_update_person_admin",
      [
        OWNER.auth,
        OWNER.app,
        lifePersonId,
        verBeforeResign.version,
        "EMP-LIFE-001",
        "Lifecycle Staff Original",
        null,
        "INACTIVE",
        "Staff resigned",
        nextUuid(),
        sha256("life:resign"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "date", "text", "text", "uuid", "text"],
    );
    const resignedProfile = await serviceRpc(
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, lifePersonId, null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(resignedProfile.person.status, "INACTIVE");
    assert.ok(resignedProfile.person.deactivated_at);

    await serviceRpc(
      "org_department_update_person_admin",
      [
        OWNER.auth,
        OWNER.app,
        lifePersonId,
        resignedProfile.person.version,
        "EMP-LIFE-001",
        "Lifecycle Staff Original",
        null,
        "ACTIVE",
        "Staff re-hired",
        nextUuid(),
        sha256("life:rehire"),
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "date", "text", "text", "uuid", "text"],
    );
    const rehiredProfile = await serviceRpc(
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, lifePersonId, null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(rehiredProfile.person.person_id, lifePersonId);
    assert.equal(rehiredProfile.person.employee_code, "EMP-LIFE-001");
    assert.equal(rehiredProfile.person.status, "ACTIVE");
    assert.equal(rehiredProfile.person.deactivated_at, null);

    // (e) Department transfer: RECRUITMENT -> MARKETING; department_history preserves both periods
    const currentMemId = rehiredProfile.organization_and_projects.active_department.membership_id;
    await serviceRpc(
      "org_department_transfer_person_member_admin",
      [
        OWNER.auth,
        OWNER.app,
        lifePersonId,
        deptByKey.MARKETING,
        rehiredProfile.person.version,
        currentMemId,
        "Department transfer to Marketing",
        nextUuid(),
        sha256("life:dept-transfer"),
      ],
      ["uuid", "uuid", "uuid", "uuid", "integer", "uuid", "text", "uuid", "text"],
    );
    const afterTransfer = await serviceRpc(
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, lifePersonId, null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(afterTransfer.organization_and_projects.active_department.department_id, deptByKey.MARKETING);
    assert.equal(afterTransfer.organization_and_projects.department_history.length, 2);
    assert.equal(afterTransfer.organization_and_projects.department_history.filter((d) => d.is_active).length, 1);
    assert.equal(afterTransfer.organization_and_projects.department_history.filter((d) => !d.is_active).length, 1);

    // (f) Real concurrent Admin edits on hrp_profile_update_fields_admin with same expected_version
    const c1 = await connect(port, "hrp_p4_occ_1");
    const c2 = await connect(port, "hrp_p4_occ_2");
    clients.push(c1, c2);
    const sharedVer = afterTransfer.person.version;

    const [occ1, occ2] = await Promise.all([
      roleRpcOn(
        c1,
        "service_role",
        "hrp_profile_update_fields_admin",
        [
          OWNER.auth,
          OWNER.app,
          lifePersonId,
          sharedVer,
          "0901111222",
          "life.one@hrpartner.vn",
          "Ha Noi",
          "Marketing Lead A",
          "Concurrent edit A",
          `p4-occ-a-${seq++}`,
        ],
        ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
      )
        .then((data) => ({ ok: true, data }))
        .catch((err) => ({ ok: false, code: err?.code, message: err?.message })),
      roleRpcOn(
        c2,
        "service_role",
        "hrp_profile_update_fields_admin",
        [
          OWNER.auth,
          OWNER.app,
          lifePersonId,
          sharedVer,
          "0903333444",
          "life.two@hrpartner.vn",
          "TP HCM",
          "Marketing Lead B",
          "Concurrent edit B",
          `p4-occ-b-${seq++}`,
        ],
        ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
      )
        .then((data) => ({ ok: true, data }))
        .catch((err) => ({ ok: false, code: err?.code, message: err?.message })),
    ]);

    const winners = [occ1, occ2].filter((r) => r.ok);
    const losers = [occ1, occ2].filter((r) => !r.ok);
    assert.equal(winners.length, 1, "Exactly one concurrent edit must win");
    assert.equal(losers.length, 1, "Exactly one concurrent edit must lose");
    assert.equal(winners[0].data.version, sharedVer + 1);
    assert.equal(losers[0].code, "PT409");
    assert.match(losers[0].message, /VERSION_CONFLICT/);

    // (h) Mobile DTO / RBAC / KPI / Leave balance parity intact!
    // (h.1) Mobile actor context DTO has no extraneous hrp_profile keys
    const actorCtx = await serviceRpc(
      "direct_entry_resolve_actor_context",
      [newAcc.auth],
      ["uuid"],
    );
    assert.equal(actorCtx.app_user_id, newAcc.app);
    assert.equal("hrp_profile" in actorCtx, false);
    assert.equal("phone" in actorCtx, false);
    assert.equal("job_title" in actorCtx, false);

    // (h.2) KPI parity vs direct_entry_reporting_overview
    const monthStart = `${todayVn.slice(0, 7)}-01`;
    const newAccMe = await serviceRpc(
      "hrp_profile_get_me",
      [newAcc.auth, newAcc.app, monthStart, todayVn, todayVn],
      ["uuid", "uuid", "date", "date", "date"],
    );
    const overview = await serviceRpc(
      "direct_entry_reporting_overview",
      [newAcc.auth, newAcc.app, monthStart, todayVn, "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );
    assert.equal(newAccMe.recruitment_kpi.hired_confirmed_count, overview.kpi.hired_in_period_count);
    assert.equal(newAccMe.recruitment_kpi.hired_confirmed_count, 1);

    // (h.3) Leave balance parity (read-only zero-write vs leave_management_get_my_summary)
    const staffLeaveAcc = linkedBaseline[5].acc;
    const leaveBeforeSnap = await snapshotLeaveLedgerTables();
    const staffMe = await serviceRpc(
      "hrp_profile_get_me",
      [staffLeaveAcc.auth, staffLeaveAcc.app, null, null, null],
      ["uuid", "uuid", "date", "date", "date"],
    );
    const leaveAfterReadSnap = await snapshotLeaveLedgerTables();
    assert.deepEqual(leaveAfterReadSnap, leaveBeforeSnap, "hrp_profile_get_me must not write leave tables");

    const leaveSummary = await serviceRpc(
      "leave_management_get_my_summary",
      [staffLeaveAcc.auth, staffLeaveAcc.app, currentYear],
      ["uuid", "uuid", "integer"],
    );
    assert.equal(
      staffMe.attendance_leave_work.leave.balance.available_units,
      leaveSummary.balance.available_units,
    );
    assert.equal(
      staffMe.attendance_leave_work.leave.balance.total_granted_units,
      leaveSummary.balance.total_granted_units,
    );

    // (h.4) RBAC & external isolation
    const nonAdminOther = await tryServiceRpc(
      "hrp_profile_get_detail_admin",
      [staffLeaveAcc.auth, staffLeaveAcc.app, lifePersonId, null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(nonAdminOther.ok, false);
    assert.equal(nonAdminOther.code, "PT403");

    const nonAdminCrossPatch = await tryServiceRpc(
      "hrp_profile_update_fields_admin",
      [
        staffLeaveAcc.auth,
        staffLeaveAcc.app,
        lifePersonId,
        1,
        "0909999999",
        null,
        null,
        null,
        "Cross edit must be denied",
        "p4-nonadmin-cross-patch-1",
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(nonAdminCrossPatch.ok, false);
    assert.equal(nonAdminCrossPatch.code, "42501");

    const nonAdminSelfPatch = await tryServiceRpc(
      "hrp_profile_update_fields_admin",
      [
        staffLeaveAcc.auth,
        staffLeaveAcc.app,
        linkedBaseline[5].personId,
        1,
        "0909999999",
        null,
        null,
        null,
        "",
        "p4-nonadmin-self-patch-1",
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(nonAdminSelfPatch.ok, true);
    assert.equal(nonAdminSelfPatch.data.phone, "0909999999");

    for (const extAcc of [vendorPartner, ctvPartner, workerPortalAccounts[0]]) {
      const extMe = await tryServiceRpc(
        "hrp_profile_get_me",
        [extAcc.auth, extAcc.app, null, null, null],
        ["uuid", "uuid", "date", "date", "date"],
      );
      assert.equal(extMe.ok, false);
      assert.equal(extMe.code, "PT403");
      assert.match(extMe.message, /EXTERNAL_ACCOUNT_FORBIDDEN/);
    }
  });
});
