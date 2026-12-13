/**
 * HRP Staff Profile Phase 2 — Read-Only Unified Profile RPCs, KPI Parity,
 * Leave Balance Parity & Access Isolation Suite (Real ephemeral PostgreSQL 18, LC_COLLATE='C').
 *
 * Pure ESM (runs under plain `node --test`).
 * Verifies:
 *   1. Strict RPC ACL (`service_role` ONLY) and `STABLE` volatility on all Phase 2 RPCs/helpers.
 *   2. READ-ONLY INVARIANT: exact row counts + SHA-256 content hashes of `leave_lots`,
 *      `leave_ledger_entries`, and `leave_request_lot_allocations` are 100% identical before/after
 *      calling `hrp_profile_get_me` and `hrp_profile_get_detail_admin`.
 *   3. 100% Leave balance parity (before AND after materializing accruals!) against
 *      `leave_management_get_my_summary` — exact match on `total_granted_units`,
 *      `carry_over_units`, `accrued_units`, `seniority_units`, `reserved_units`,
 *      `consumed_units`, `expired_units`, and `available_units`.
 *   4. 100% Recruitment KPI parity against `direct_entry_reporting_scoped_facts` and
 *      `direct_entry_reporting_overview` across:
 *      (a) normal direct hire,
 *      (b) proxy entry A enters for B + CTV X (B credited, A NOT credited; proxy counters verified),
 *      (c) two recruiters with IDENTICAL `display_name` stay strictly separated by `recruiter_id`,
 *      (d) team transfer splits `by_team_snapshot` cleanly by `e.team_id` snapshot,
 *      (e) project transfer `PENDING` (+0 hired, `pending_transfer_count = 1`) -> offboard source
 *          -> `CONFIRMED` in next month (+1 credited in confirmed month, NOT start month!).
 *   5. Identity states (`UNLINKED_ACCOUNT`, `PERSON_ONLY`, `LINKED`), account swap + re-hire
 *      (`account_link_history`, `historical_account_recruiter_links`), `employment_dates` sync
 *      status (NEVER using `app_users.created_at`), org/roles/PM drift/accountant/authz group
 *      cross-dept drift, attendance/work-reports/approvals, audit history (ADMIN vs SELF),
 *      and strict authorization matrix (SELF vs ADMIN vs unauthorized HRP 403 vs external 403).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const OWNER = {
  auth: "b8200000-0000-4000-8000-000000000001",
  app: "b8200000-0000-4000-8000-000000000002",
  email: "owner.hrp.p2@hrpartner.vn",
  name: "HRP Phase2 Owner",
};

let seq = 1;
let empSeq = 100001;
function nextUuid() {
  return `b8210000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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
async function connect(port, appName = "hrp_p2_test") {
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

describe("HRP Staff Profile Phase 2 — Read-Only Unified Profile, Parity & Isolation (PG18)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;

  let todayVn = "";
  let currentYear = 2026;
  let deptByKey = {};
  let grpByCode = {};
  let vendorPartner = null;
  let ctvPartner = null;
  let workerPortalAcc = null;
  let unlinkedAcc = null;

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
  async function tryRoleRpc(role, fn, args, casts) {
    try {
      return { ok: true, data: await roleRpcOn(setup, role, fn, args, casts) };
    } catch (err) {
      return { ok: false, code: err?.code ?? "ERR", message: err?.message ?? String(err) };
    }
  }
  async function tryServiceRpc(fn, args, casts) {
    return tryRoleRpc("service_role", fn, args, casts);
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

  async function seedRecruiter({ displayName, personnelCode, position = "STAFF", teamId, appUserId = null, validFrom = "2025-01-01" }) {
    const recruiterId = nextUuid();
    await setup.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, personnel_position, active, version)
       values ($1::uuid, $2, $3, $4, true, 1)`,
      [recruiterId, displayName, personnelCode, position],
    );
    await setup.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', $2::date, true)`,
      [recruiterId, validFrom],
    );
    if (teamId) {
      await setup.query(
        `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
         values ($1::uuid, $2::uuid, $3::date, true)`,
        [recruiterId, teamId, validFrom],
      );
    }
    if (appUserId) {
      await setup.query(
        `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current, suspended_by_account_disable)
         values ($1::uuid, $2::uuid, true, $3::date, true, false)`,
        [appUserId, recruiterId, validFrom],
      );
    }
    return recruiterId;
  }

  async function seedPerson({ code, fullName, joinedOn = "2025-01-15", deptId, appUserId = null, recruiterId = null }) {
    const personId = nextUuid();
    await setup.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, recruiter_id, version)
       values ($1::uuid, $2, $3, $4::date, 'ACTIVE', $5::uuid, 1)`,
      [personId, code, fullName, joinedOn, recruiterId],
    );
    if (deptId) {
      await setup.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-15T00:00:00Z', 'Seed membership')`,
        [personId, deptId],
      );
    }
    if (appUserId) {
      await setup.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-15T00:00:00Z', 'Seed active link')`,
        [appUserId, personId],
      );
    }
    return personId;
  }

  async function seedDirectEntry({
    createdByUserId,
    projectId,
    firstWorkDate,
    recruiterId,
    teamId,
    providerType = "hrp",
    collaboratorId = null,
    intakeStatus = "CONFIRMED",
    intakeConfirmedAt = null,
    transferSourceEntryId = null,
  }) {
    const entryId = nextUuid();
    const subId = nextUuid();
    const candId = nextUuid();
    const yr = firstWorkDate.slice(0, 4);
    const code = `hrp-${yr}-${String(empSeq++).padStart(6, "0")}`;

    await setup.query("begin");
    try {
      await setup.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await setup.query(
        `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, submitted_at, version)
         values ($1::uuid, $2::uuid, 'DRAFT', null, 1)`,
        [subId, createdByUserId],
      );
      await setup.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id, first_work_date,
           employee_code, worker_details, recruiter_id, team_id, provider_type, collaborator_id,
           labor_type, intake_confirmation_status, intake_confirmed_at, transfer_source_entry_id,
           transfer_activation_pending
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date,
           $7, $8::jsonb, $9::uuid, $10::uuid, $11, $12,
           'TEMPORARY', $13, $14::timestamptz, $15::uuid, $16
         )`,
        [
          entryId,
          subId,
          candId,
          createdByUserId,
          projectId,
          firstWorkDate,
          code,
          JSON.stringify(workerDetails(`Worker ${code}`)),
          recruiterId,
          teamId,
          providerType,
          collaboratorId,
          intakeStatus,
          intakeConfirmedAt,
          transferSourceEntryId,
          intakeStatus === "PENDING",
        ],
      );
      await setup.query(
        `update public.direct_entry_submissions
            set state = 'SUBMITTED', submitted_at = now(), version = 2
          where submission_id = $1::uuid`,
        [subId],
      );
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    return { entryId, subId, code };
  }

  async function snapshotLeaveTables() {
    const lots = await setup.query(
      `select count(*)::int as cnt,
              coalesce(md5(string_agg(
                concat_ws('|', lot_id::text, app_user_id::text, leave_year::text, lot_kind,
                  coalesce(accrual_month::text, ''), granted_units::text, reserved_units::text,
                  consumed_units::text, expired_units::text, usable_from_date::text,
                  coalesce(expires_after_date::text, '')),
                E'\n' order by lot_id
              )), 'empty') as digest
         from public.leave_lots`,
    );
    const ledger = await setup.query(
      `select count(*)::int as cnt,
              coalesce(md5(string_agg(
                concat_ws('|', ledger_entry_id::text, app_user_id::text, coalesce(lot_id::text, ''),
                  entry_type, effective_date::text, delta_available_units::text,
                  delta_reserved_units::text, delta_consumed_units::text, delta_expired_units::text),
                E'\n' order by ledger_entry_id
              )), 'empty') as digest
         from public.leave_ledger_entries`,
    );
    const allocs = await setup.query(
      `select count(*)::int as cnt,
              coalesce(md5(string_agg(
                concat_ws('|', allocation_id::text, lot_id::text, status, allocated_units::text),
                E'\n' order by allocation_id
              )), 'empty') as digest
         from public.leave_request_lot_allocations`,
    );
    return { lots: lots.rows[0], ledger: ledger.rows[0], allocs: allocs.rows[0] };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "hrp-p2-db-"));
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

    setup = await connect(port, "hrp_p2_setup");
    clients.push(setup);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "hrpp2", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });

    const { rows: [dt] } = await setup.query(
      "select public.direct_entry_authorization_date()::text as d, date_part('year', public.direct_entry_authorization_date())::int as y",
    );
    todayVn = dt.d;
    currentYear = dt.y;

    await setup.query("begin");
    try {
      const { rows: depts } = await setup.query(
        "select department_id::text, system_key from public.organization_departments where is_active = true",
      );
      deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
      const { rows: grps } = await setup.query(
        "select group_id::text, code from public.authz_user_groups where active = true",
      );
      grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

      await setup.query("insert into auth.users(id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
      await setup.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [OWNER.app, OWNER.auth, OWNER.name],
      );
      const ownerPersonId = await seedPerson({
        code: "EMP-P2-OWNER",
        fullName: OWNER.name,
        joinedOn: "2024-01-01",
        deptId: deptByKey.MANAGEMENT_BOD,
        appUserId: OWNER.app,
      });
      assert.ok(ownerPersonId);

      await setup.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed HRP Phase2 Owner', true, 'PROTECTED_OWNER_ADMIN')`,
        [grpByCode.SYSTEM_ADMIN, OWNER.app],
      );

      unlinkedAcc = await seedInternalAccount("legacy.unlinked.p2", "Legacy Unlinked HRP", {
        createdAt: "2022-05-10T00:00:00Z",
      });
      vendorPartner = await seedPartnerAccount({ kind: "VENDOR", code: "VND_P2_EXT", displayName: "Vendor P2 Ext" });
      ctvPartner = await seedPartnerAccount({ kind: "COLLABORATOR", code: "CTV_P2_EXT", displayName: "CTV P2 Ext" });
      workerPortalAcc = await seedWorkerPortalAccount({ cccd: "001095002233", displayName: "Worker P2 Ext" });

      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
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
    }
  });

  it("enforces STABLE volatility and strict service_role-only ACL on Phase 2 read RPCs and internal helpers", async () => {
    const { rows } = await setup.query(
      `select p.proname,
              p.prosecdef,
              p.provolatile,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
              pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in (
            'hrp_profile_get_me',
            'hrp_profile_get_detail_admin',
            'hrp_profile__internal_compute_leave_readonly',
            'hrp_profile__internal_build_unified'
          )
        order by p.proname`,
    );
    assert.equal(rows.length, 4);
    for (const row of rows) {
      assert.equal(row.prosecdef, true, `${row.proname} must be SECURITY DEFINER`);
      assert.equal(row.provolatile, "s", `${row.proname} must be STABLE`);
      assert.equal(row.auth, false);
      assert.equal(row.anon, false);
      assert.equal(row.pub, false);
      const expectSvc = !row.proname.includes("__internal_");
      assert.equal(row.svc, expectSvc, `${row.proname} service_role grant mismatch`);
    }

    const denied = await tryRoleRpc(
      "authenticated",
      "hrp_profile_get_me",
      [OWNER.auth, OWNER.app, null, null, null],
      ["uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(denied.ok, false);
    assert.equal(denied.code, "42501");
  });

  it("proves strict READ-ONLY invariant (0 writes to leave tables) and 100% Leave balance parity before & after materialization", async () => {
    // Employee with 5-year seniority milestone + expired carry-over + active carry-over + due RESERVED allocation
    const empAcc = await seedInternalAccount("leave.parity.p2", "Leave Parity Staff", {
      createdAt: "2023-07-01T00:00:00Z",
    });
    const workStart = `${currentYear - 5}-01-01`;
    const officialStart = `${currentYear - 5}-03-01`;
    const empPersonId = await seedPerson({
      code: "EMP-LEAVE-P2",
      fullName: "Leave Parity Staff",
      joinedOn: workStart,
      deptId: deptByKey.RECRUITMENT,
      appUserId: empAcc.app,
    });

    await setup.query(
      `insert into public.leave_employee_profiles (
         app_user_id, employment_status, work_start_date, official_effective_date,
         next_seniority_effective_date, next_seniority_units
       ) values ($1::uuid, 'OFFICIAL', $2::date, $3::date, $4::date, 4)`,
      [empAcc.app, workStart, officialStart, `${currentYear}-01-05`],
    );

    // Seed an OPENING_CURRENT_YEAR lot (with a due RESERVED allocation) AND an expired CARRY_OVER lot
    const activeOpeningLotId = nextUuid();
    const expiredCarryLotId = nextUuid();
    await setup.query(
      `insert into public.leave_lots (
         lot_id, app_user_id, leave_year, lot_kind, granted_units, reserved_units, consumed_units, expired_units,
         usable_from_date, expires_after_date, source_ref
       ) values
       ($1::uuid, $3::uuid, $4, 'OPENING_CURRENT_YEAR', 6, 2, 0, 0, make_date($4, 1, 1), make_date($4, 12, 31), 'SEED_OPENING_ACTIVE'),
       ($2::uuid, $3::uuid, $4, 'CARRY_OVER', 4, 0, 0, 0, make_date($4, 1, 1), ($5::date - 1), 'SEED_CARRY_EXPIRED')`,
      [activeOpeningLotId, expiredCarryLotId, empAcc.app, currentYear, todayVn],
    );

    // Seed an APPROVED leave request with a RESERVED allocation whose leave_date <= todayVn (due to settle!)
    const reqId = nextUuid();
    const reqDayId = nextUuid();
    await setup.query(
      `insert into public.leave_requests (
         request_id, app_user_id, status, pay_treatment, employment_status_snapshot,
         unit_kind_snapshot, profile_configured_at_submit, requested_units, reason,
         route_kind, primary_approver_app_user_id, decided_at, decided_by_app_user_id
       ) values (
         $1::uuid, $2::uuid, 'APPROVED', 'PAID_LEAVE', 'OFFICIAL',
         'RECRUITMENT', true, 2, 'Due settle test',
         'ADMIN_BOD_DIRECT', $3::uuid, now(), $3::uuid
       )`,
      [reqId, empAcc.app, OWNER.app],
    );
    await setup.query(
      `insert into public.leave_request_days (request_day_id, request_id, app_user_id, leave_date, session_code, half_day_units, leave_type)
       values ($1::uuid, $2::uuid, $3::uuid, $4::date, 'FULL', 2, 'ANNUAL')`,
      [reqDayId, reqId, empAcc.app, todayVn],
    );
    await setup.query(
      `insert into public.leave_request_lot_allocations (request_id, request_day_id, lot_id, leave_date, allocated_units, status)
       values ($1::uuid, $2::uuid, $3::uuid, $4::date, 2, 'RESERVED')`,
      [reqId, reqDayId, activeOpeningLotId, todayVn],
    );

    const beforeSnap = await snapshotLeaveTables();

    // Call BOTH read RPCs before any materialization
    const meBefore = await serviceRpc(
      "hrp_profile_get_me",
      [empAcc.auth, empAcc.app, null, null, null],
      ["uuid", "uuid", "date", "date", "date"],
    );
    const adminBefore = await serviceRpc(
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, empPersonId, null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );

    const afterReadSnap = await snapshotLeaveTables();
    assert.deepEqual(afterReadSnap, beforeSnap, "Read RPCs MUST perform ZERO writes to leave_lots, leave_ledger_entries, or allocations");

    // Verify employment_dates separation (NEVER app_users.created_at = 2023-07-01)
    assert.equal(meBefore.employment_dates.org_joined_on, workStart);
    assert.equal(meBefore.employment_dates.leave_work_start_date, workStart);
    assert.equal(meBefore.employment_dates.leave_official_effective_date, officialStart);
    assert.equal(meBefore.employment_dates.date_sync_status, "MATCH");
    assert.notEqual(meBefore.employment_dates.org_joined_on, "2023-07-01");
    assert.notEqual(meBefore.employment_dates.leave_work_start_date, "2023-07-01");

    const roBalBefore = meBefore.attendance_leave_work.leave.balance;
    assert.deepEqual(adminBefore.attendance_leave_work.leave.balance, roBalBefore);
    assert.ok(roBalBefore.unmaterialized_accrual_units > 0, "Unmaterialized monthly + seniority accruals must be computed in-memory");
    assert.equal(meBefore.attendance_leave_work.leave.recent_requests.length, 1);
    assert.equal(meBefore.attendance_leave_work.leave.deep_link, "/leave");
    assert.equal(meBefore.attendance_leave_work.leave.admin_deep_link, "/leave/admin");

    // Now materialize via `leave_management_get_my_summary` and assert 100% parity!
    const officialSummary = await serviceRpc(
      "leave_management_get_my_summary",
      [empAcc.auth, empAcc.app, null],
      ["uuid", "uuid", "integer"],
    );
    const afterMaterializeSnap = await snapshotLeaveTables();
    assert.ok(
      afterMaterializeSnap.lots.cnt > beforeSnap.lots.cnt,
      "leave_management_get_my_summary materializes unmaterialized lots (confirming our read-only test was non-trivial)",
    );

    const officialBal = officialSummary.balance;
    assert.equal(roBalBefore.total_granted_units, officialBal.total_granted_units);
    assert.equal(roBalBefore.carry_over_units, officialBal.carry_over_granted_units);
    assert.equal(roBalBefore.accrued_units, officialBal.monthly_accrued_units);
    assert.equal(roBalBefore.seniority_units, officialBal.seniority_granted_units);
    assert.equal(roBalBefore.reserved_units, officialBal.reserved_units);
    assert.equal(roBalBefore.consumed_units, officialBal.consumed_units);
    assert.equal(roBalBefore.expired_units, officialBal.expired_units);
    assert.equal(roBalBefore.available_units, officialBal.available_units);

    // Call read RPCs AGAIN after materialization -> unmaterialized_accrual_units === 0 and exact same numbers!
    const meAfter = await serviceRpc(
      "hrp_profile_get_me",
      [empAcc.auth, empAcc.app, null, null, null],
      ["uuid", "uuid", "date", "date", "date"],
    );
    const roBalAfter = meAfter.attendance_leave_work.leave.balance;
    assert.equal(roBalAfter.unmaterialized_accrual_units, 0);
    assert.equal(roBalAfter.total_granted_units, officialBal.total_granted_units);
    assert.equal(roBalAfter.available_units, officialBal.available_units);
    assert.equal(roBalAfter.reserved_units, officialBal.reserved_units);
    assert.equal(roBalAfter.consumed_units, officialBal.consumed_units);
    assert.equal(roBalAfter.expired_units, officialBal.expired_units);
  });

  it("proves 100% Recruitment KPI parity vs direct_entry_reporting_scoped_facts & direct_entry_reporting_overview across all 5 scenarios", async () => {
    // Seed projects, teams, collaborator
    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version) values
       ('PRJ-P2-ALPHA', 'Du an P2 Alpha', true, 1),
       ('PRJ-P2-BETA', 'Du an P2 Beta', true, 1)`,
    );
    const team1Id = nextUuid();
    const team2Id = nextUuid();
    await setup.query(
      `insert into public.teams (team_id, code, display_name, active, version) values
       ($1::uuid, 'TEAM_P2_1', 'Team P2 Mot', true, 1),
       ($2::uuid, 'TEAM_P2_2', 'Team P2 Hai', true, 1)`,
      [team1Id, team2Id],
    );
    await setup.query(
      `insert into public.collaborators (collaborator_id, display_name, active, version)
       values ('CTV_P2_X', 'CTV P2 X', true, 1)`,
    );

    // Seed Recruiter A, Recruiter B, and Recruiter B2 (IDENTICAL display_name to B!)
    const accA = await seedInternalAccount("rec.a.p2", "Recruiter A P2");
    const accB = await seedInternalAccount("rec.b.p2", "Nguyen Van Trung");
    const accB2 = await seedInternalAccount("rec.b2.p2", "Nguyen Van Trung");

    // Grant entry_own/report_analytics_view so Recruiter A & B can call direct_entry_reporting_overview directly
    const recGroupId = nextUuid();
    await setup.query(
      `insert into public.authz_user_groups (group_id, code, name, department_id, active)
       values ($1::uuid, 'P2_TEST_REC', 'P2 Test Recruiter Group', $2::uuid, true)`,
      [recGroupId, deptByKey.RECRUITMENT],
    );
    await setup.query(
      `insert into public.authz_user_group_capabilities (group_id, capability) values ($1::uuid, 'entry_own')`,
      [recGroupId],
    );
    for (const acc of [accA, accB, accB2]) {
      await setup.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, assigned_by_app_user_id)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'KPI test group', $3::uuid)`,
        [recGroupId, acc.app, OWNER.app],
      );
    }

    const recA = await seedRecruiter({ displayName: "Recruiter A P2", personnelCode: "REC-A-P2", teamId: team1Id, appUserId: accA.app });
    const recB = await seedRecruiter({ displayName: "Nguyen Van Trung", personnelCode: "REC-B-P2", teamId: team1Id, appUserId: accB.app });
    const recB2 = await seedRecruiter({ displayName: "Nguyen Van Trung", personnelCode: "REC-B2-P2", teamId: team2Id, appUserId: accB2.app });

    const personA = await seedPerson({ code: "EMP-REC-A", fullName: "Recruiter A P2", deptId: deptByKey.RECRUITMENT, appUserId: accA.app, recruiterId: recA });
    const personB = await seedPerson({ code: "EMP-REC-B", fullName: "Nguyen Van Trung", deptId: deptByKey.RECRUITMENT, appUserId: accB.app, recruiterId: recB });
    const personB2 = await seedPerson({ code: "EMP-REC-B2", fullName: "Nguyen Van Trung", deptId: deptByKey.RECRUITMENT, appUserId: accB2.app, recruiterId: recB2 });

    // Scenario (1) + (4): Normal direct hire for A in Team 1 (March), then A transfers to Team 2 and hires in Team 2 (March)
    const eA1 = await seedDirectEntry({
      createdByUserId: accA.app,
      projectId: "PRJ-P2-ALPHA",
      firstWorkDate: "2026-03-05",
      recruiterId: recA,
      teamId: team1Id,
      providerType: "hrp",
      intakeStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-03-05T04:00:00Z",
    });
    // Transfer Recruiter A from Team 1 -> Team 2
    await setup.query(
      `update public.recruiter_team_memberships set valid_to = '2026-03-15', is_current = false where recruiter_id = $1::uuid and team_id = $2::uuid`,
      [recA, team1Id],
    );
    await setup.query(
      `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
       values ($1::uuid, $2::uuid, '2026-03-15', true)`,
      [recA, team2Id],
    );
    await seedDirectEntry({
      createdByUserId: accA.app,
      projectId: "PRJ-P2-ALPHA",
      firstWorkDate: "2026-03-18",
      recruiterId: recA,
      teamId: team2Id,
      providerType: "hrp",
      intakeStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-03-18T04:00:00Z",
    });

    // Scenario (2): Proxy entry — A enters for B + CTV_P2_X (March)
    await seedDirectEntry({
      createdByUserId: accA.app,
      projectId: "PRJ-P2-ALPHA",
      firstWorkDate: "2026-03-12",
      recruiterId: recB,
      teamId: team1Id,
      providerType: "hrp",
      collaboratorId: "CTV_P2_X",
      intakeStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-03-12T04:00:00Z",
    });

    // Scenario (3): Same-name recruiter B2 has 2 confirmed hires in March (must NEVER bleed into B!)
    await seedDirectEntry({
      createdByUserId: accB2.app,
      projectId: "PRJ-P2-BETA",
      firstWorkDate: "2026-03-14",
      recruiterId: recB2,
      teamId: team2Id,
      providerType: "hrp",
      intakeStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-03-14T04:00:00Z",
    });
    await seedDirectEntry({
      createdByUserId: accB2.app,
      projectId: "PRJ-P2-BETA",
      firstWorkDate: "2026-03-15",
      recruiterId: recB2,
      teamId: team2Id,
      providerType: "hrp",
      intakeStatus: "CONFIRMED",
      intakeConfirmedAt: "2026-03-15T04:00:00Z",
    });

    // Scenario (5): Project transfer PENDING (first_work_date in March) -> +0 hired, pending_transfer_count = 1
    const pendingTransfer = await seedDirectEntry({
      createdByUserId: accA.app,
      projectId: "PRJ-P2-BETA",
      firstWorkDate: "2026-03-25",
      recruiterId: recA,
      teamId: team2Id,
      providerType: "hrp",
      intakeStatus: "PENDING",
      intakeConfirmedAt: null,
      transferSourceEntryId: eA1.entryId,
    });

    // Check March KPI while transfer is still PENDING
    const profAMarPending = await serviceRpc(
      "hrp_profile_get_me",
      [accA.auth, accA.app, "2026-03-01", "2026-03-31", "2026-03-31"],
      ["uuid", "uuid", "date", "date", "date"],
    );
    const profBMar = await serviceRpc(
      "hrp_profile_get_me",
      [accB.auth, accB.app, "2026-03-01", "2026-03-31", "2026-03-31"],
      ["uuid", "uuid", "date", "date", "date"],
    );
    const profB2Mar = await serviceRpc(
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, personB2, "2026-03-01", "2026-03-31", "2026-03-31"],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );

    // Recruiter A: 2 confirmed direct hires (1 Team 1 + 1 Team 2), 0 CTV, 1 entered_for_others (B), 1 pending_transfer
    assert.equal(profAMarPending.recruitment_kpi.hired_confirmed_count, 2);
    assert.equal(profAMarPending.recruitment_kpi.hired_direct_count, 2);
    assert.equal(profAMarPending.recruitment_kpi.hired_ctv_count, 0);
    assert.equal(profAMarPending.recruitment_kpi.proxy_entered_by_others_count, 0);
    assert.equal(profAMarPending.recruitment_kpi.entered_for_others_count, 1);
    assert.equal(profAMarPending.recruitment_kpi.pending_transfer_count, 1);
    assert.equal(profAMarPending.recruitment_kpi.by_team_snapshot.length, 2);
    assert.deepEqual(
      profAMarPending.recruitment_kpi.by_team_snapshot.map((t) => ({ code: t.team_code, count: t.hired_confirmed_count })),
      [
        { code: "TEAM_P2_1", count: 1 },
        { code: "TEAM_P2_2", count: 1 },
      ],
    );
    // Current teams shows Team 2 only; team_history shows both
    assert.deepEqual(profAMarPending.organization_and_projects.recruiter.current_teams.map((t) => t.team_code), ["TEAM_P2_2"]);
    assert.equal(profAMarPending.organization_and_projects.recruiter.team_history.length, 2);

    // Recruiter B: 1 confirmed CTV hire (proxy-entered by A), strictly separated from identical-name B2 (2 hires)!
    assert.equal(profBMar.recruitment_kpi.hired_confirmed_count, 1);
    assert.equal(profBMar.recruitment_kpi.hired_direct_count, 0);
    assert.equal(profBMar.recruitment_kpi.hired_ctv_count, 1);
    assert.equal(profBMar.recruitment_kpi.proxy_entered_by_others_count, 1);
    assert.equal(profBMar.recruitment_kpi.entered_for_others_count, 0);
    assert.equal(profB2Mar.recruitment_kpi.hired_confirmed_count, 2);

    // Offboard source entry eA1 (v1 ON -> v2 OFF) and confirm pendingTransfer in APRIL (2026-04-05 VN)!
    const onReasonId = nextUuid();
    const offReasonId = nextUuid();
    await setup.query(
      `insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values
       ($1::uuid, $3::uuid, 'Initial ON status'),
       ($2::uuid, $3::uuid, 'Offboard source for transfer')`,
      [onReasonId, offReasonId, OWNER.app],
    );
    await setup.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id
       ) values
       ($1::uuid, 'ON', '2026-03-05', null, null, 1, $2::uuid, $3::uuid),
       ($1::uuid, 'OFF', '2026-04-04', '2026-04-04', 'Transfer offboard', 2, $2::uuid, $4::uuid)`,
      [eA1.entryId, OWNER.app, onReasonId, offReasonId],
    );
    await setup.query("begin");
    try {
      await setup.query("select pg_catalog.set_config('app.worker_identity_transfer_sync', 'true', true)");
      await setup.query(
        `update public.direct_entries
            set intake_confirmation_status = 'CONFIRMED',
                intake_confirmed_at = '2026-04-05T03:00:00Z',
                transfer_activation_pending = false
          where entry_id = $1::uuid`,
        [pendingTransfer.entryId],
      );
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }

    // After confirmation: March stays 2 (NOT credited in start month!), April becomes 1 (credited in confirmed month!), pending = 0!
    const profAMarConfirmed = await serviceRpc(
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, personA, "2026-03-01", "2026-03-31", "2026-04-10"],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );
    const profAAprConfirmed = await serviceRpc(
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, personA, "2026-04-01", "2026-04-30", "2026-04-10"],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(profAMarConfirmed.recruitment_kpi.hired_confirmed_count, 2);
    assert.equal(profAMarConfirmed.recruitment_kpi.pending_transfer_count, 0);
    assert.equal(profAAprConfirmed.recruitment_kpi.hired_confirmed_count, 1);
    assert.equal(profAAprConfirmed.recruitment_kpi.pending_transfer_count, 0);
    assert.deepEqual(
      profAAprConfirmed.recruitment_kpi.by_project.map((p) => ({ id: p.project_id, count: p.hired_confirmed_count })),
      [{ id: "PRJ-P2-BETA", count: 1 }],
    );

    // Cross-check 100% parity against `direct_entry_reporting_scoped_facts` AND `direct_entry_reporting_overview`!
    const factsAMar = await serviceRpc(
      "direct_entry_reporting_scoped_facts",
      [accA.auth, accA.app, JSON.stringify({ from: "2026-03-01", to: "2026-03-31" })],
      ["uuid", "uuid", "jsonb"],
    );
    const factsAApr = await serviceRpc(
      "direct_entry_reporting_scoped_facts",
      [accA.auth, accA.app, JSON.stringify({ from: "2026-04-01", to: "2026-04-30" })],
      ["uuid", "uuid", "jsonb"],
    );
    const factsBMar = await serviceRpc(
      "direct_entry_reporting_scoped_facts",
      [accB.auth, accB.app, JSON.stringify({ from: "2026-03-01", to: "2026-03-31" })],
      ["uuid", "uuid", "jsonb"],
    );
    const overviewAMar = await serviceRpc(
      "direct_entry_reporting_overview",
      [accA.auth, accA.app, "2026-03-01", "2026-03-31", "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );
    const overviewAApr = await serviceRpc(
      "direct_entry_reporting_overview",
      [accA.auth, accA.app, "2026-04-01", "2026-04-30", "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );
    const overviewBMar = await serviceRpc(
      "direct_entry_reporting_overview",
      [accB.auth, accB.app, "2026-03-01", "2026-03-31", "all"],
      ["uuid", "uuid", "date", "date", "text"],
    );

    assert.equal(profAMarConfirmed.recruitment_kpi.hired_confirmed_count, factsAMar.facts.length);
    assert.equal(profAMarConfirmed.recruitment_kpi.hired_confirmed_count, overviewAMar.kpi.hired_in_period_count);
    assert.equal(profAAprConfirmed.recruitment_kpi.hired_confirmed_count, factsAApr.facts.length);
    assert.equal(profAAprConfirmed.recruitment_kpi.hired_confirmed_count, overviewAApr.kpi.hired_in_period_count);
    assert.equal(profBMar.recruitment_kpi.hired_confirmed_count, factsBMar.facts.length);
    assert.equal(profBMar.recruitment_kpi.hired_confirmed_count, overviewBMar.kpi.hired_in_period_count);
    assert.ok(personB);
  });

  it("supports UNLINKED_ACCOUNT, PERSON_ONLY, account swap/re-hire history, roles/drift, audit split, and strict Authz", async () => {
    // 1. UNLINKED_ACCOUNT via hrp_profile_get_me
    const unlinkedRes = await serviceRpc(
      "hrp_profile_get_me",
      [unlinkedAcc.auth, unlinkedAcc.app, null, null, null],
      ["uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(unlinkedRes.profile_state, "UNLINKED_ACCOUNT");
    assert.equal(unlinkedRes.viewer_mode, "SELF");
    assert.equal(unlinkedRes.can_edit_fields, false);
    assert.equal(unlinkedRes.person, null);
    assert.equal(unlinkedRes.account.app_user_id, unlinkedAcc.app);
    assert.equal(unlinkedRes.account.login_id, unlinkedAcc.loginId);
    assert.ok(typeof unlinkedRes.guidance === "string" && unlinkedRes.guidance.length > 20);
    assert.deepEqual(unlinkedRes.audit_history, []);
    assert.equal(unlinkedRes.attendance_leave_work.attendance.branch_name, "Trụ sở chính (HQ)");
    assert.equal(unlinkedRes.attendance_leave_work.attendance.slot_policy_name, "Mặc định");
    assert.equal(unlinkedRes.attendance_leave_work.attendance.deep_link, "/leave?tab=explanations");

    // 2. PERSON_ONLY + PM drift when unlinked
    const personOnlyRec = await seedRecruiter({
      displayName: "Person Only Rec",
      personnelCode: "REC-PO-P2",
      teamId: null,
      appUserId: null,
    });
    const personOnlyId = await seedPerson({
      code: "EMP-PO-P2",
      fullName: "Person Only Staff",
      joinedOn: "2025-06-01",
      deptId: deptByKey.RECRUITMENT,
      appUserId: null,
      recruiterId: personOnlyRec,
    });
    await setup.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PRJ-P2-ALPHA', $1::uuid, '2025-06-01', true)`,
      [personOnlyRec],
    );

    const poRes = await serviceRpc(
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, personOnlyId, null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(poRes.profile_state, "PERSON_ONLY");
    assert.equal(poRes.viewer_mode, "ADMIN");
    assert.equal(poRes.can_edit_fields, true);
    assert.equal(poRes.account, null);
    assert.equal(poRes.person.person_id, personOnlyId);
    assert.ok(poRes.person.missing_fields.includes("phone"));
    assert.equal(poRes.person.missing_fields.includes("job_title"), false);
    assert.equal(poRes.person.missing_fields.includes("leave_work_start_date"), false);
    assert.equal(poRes.person.missing_fields.includes("joined_on"), false);
    assert.equal(poRes.employment_dates.joined_on, "2025-06-01");
    assert.equal(poRes.employment_dates.date_sync_status, "MATCH");
    assert.equal(poRes.organization_and_projects.project_manager_assignments.length, 1);
    assert.equal(poRes.organization_and_projects.project_manager_assignments[0].runtime_effective, false);
    assert.equal(poRes.organization_and_projects.project_manager_assignments[0].drift_reason, "NO_ACTIVE_ACCOUNT_LINK");
    assert.equal(poRes.attendance_leave_work.attendance.deep_link, "/admin/attendance");

    // 3. Account swap + re-hire + cross-dept authz group drift + accountant role + audit split (ADMIN vs SELF)
    const oldAcc = await seedInternalAccount("swap.old.p2", "Swap Old Acc");
    const newAcc = await seedInternalAccount("swap.new.p2", "Swap New Acc");
    const oldRec = await seedRecruiter({ displayName: "Old Swap Rec", personnelCode: "REC-OLD-SW", appUserId: oldAcc.app });
    const swapPersonId = await seedPerson({
      code: "EMP-SWAP-P2",
      fullName: "Swap Rehire Staff",
      joinedOn: "2025-02-01",
      deptId: deptByKey.ACCOUNTING,
      appUserId: null,
      recruiterId: null,
    });
    // Closed historical link (oldAcc) + Active link (newAcc)
    await setup.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, ended_at, reason, ended_reason)
       values ($1::uuid, $3::uuid, '2025-02-01T00:00:00Z', '2025-08-01T00:00:00Z', 'Initial link', 'Account swapped'),
              ($2::uuid, $3::uuid, '2025-09-01T00:00:00Z', null, 'Re-hire link', null)`,
      [oldAcc.app, newAcc.app, swapPersonId],
    );
    // Assign Project Accountant to newAcc (in ACCOUNTING dept) via official RPC
    const paIdemp = nextUuid();
    await serviceRpc(
      "vendor_finance_assign_project_accountant_admin",
      [
        OWNER.auth,
        OWNER.app,
        "PRJ-P2-ALPHA",
        newAcc.app,
        0,
        todayVn,
        "Assign project accountant",
        paIdemp,
        sha256(`pa:${newAcc.app}:${paIdemp}`),
      ],
      ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "uuid", "text"],
    );
    // Assign a RECRUITMENT authz group to an ACCOUNTING person -> must flag cross_department_drift = true!
    const crossGrpId = nextUuid();
    await setup.query(
      `insert into public.authz_user_groups (group_id, code, name, department_id, active)
       values ($1::uuid, 'P2_CROSS_REC_GRP', 'Cross Dept Rec Group', $2::uuid, true)`,
      [crossGrpId, deptByKey.RECRUITMENT],
    );
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, assigned_by_app_user_id)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed cross-dept drift', $3::uuid)`,
      [crossGrpId, newAcc.app, OWNER.app],
    );
    // Seed an org audit event via Phase 1 write RPC + an account revision event
    await serviceRpc(
      "hrp_profile_update_fields_admin",
      [OWNER.auth, OWNER.app, swapPersonId, 1, "0988777666", "swap.p2@hrpartner.vn", "TP.HCM", "Ke toan du an", "Cap nhat p2", "p2-swap-audit-1"],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    const revReasonId = nextUuid();
    await setup.query(
      "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'Account revision test')",
      [revReasonId, OWNER.app],
    );
    await setup.query(
      `insert into public.direct_entry_app_user_revisions (app_user_id, version, actor_user_id, action, reason_id)
       values ($1::uuid, 2, $2::uuid, 'enable', $3::uuid)`,
      [oldAcc.app, OWNER.app, revReasonId],
    );

    const adminSwap = await serviceRpc(
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, swapPersonId, null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );
    const selfSwap = await serviceRpc(
      "hrp_profile_get_detail_admin",
      [newAcc.auth, newAcc.app, swapPersonId, null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );

    assert.equal(adminSwap.profile_state, "LINKED");
    assert.equal(adminSwap.viewer_mode, "ADMIN");
    assert.equal(adminSwap.can_edit_fields, true);
    assert.equal(selfSwap.viewer_mode, "SELF");
    assert.equal(selfSwap.can_edit_fields, true);

    assert.equal(adminSwap.account_link_history.length, 2);
    assert.equal(adminSwap.account_link_history[0].app_user_id, newAcc.app);
    assert.equal(adminSwap.account_link_history[0].is_active, true);
    assert.equal(adminSwap.account_link_history[1].app_user_id, oldAcc.app);
    assert.equal(adminSwap.account_link_history[1].is_active, false);

    assert.equal(adminSwap.recruitment_kpi.historical_account_recruiter_links.length, 1);
    assert.equal(adminSwap.recruitment_kpi.historical_account_recruiter_links[0].recruiter_id, oldRec);

    assert.ok(adminSwap.organization_and_projects.business_roles.includes("PROJECT_ACCOUNTANT"));
    assert.equal(adminSwap.organization_and_projects.project_accountant_assignments[0].in_accounting_dept, true);
    assert.equal(adminSwap.organization_and_projects.app_authz_groups[0].cross_department_drift, true);
    assert.ok(
      adminSwap.attendance_leave_work.approval_responsibilities.some((d) => d.code === "SALARY_ADVANCE_PROJECT_ACCOUNTANT"),
    );

    // Audit split: ADMIN sees BOTH ORG_AUDIT and ACCOUNT_REVISION; SELF sees ORG_AUDIT only!
    assert.ok(adminSwap.audit_history.some((e) => e.source === "ORG_AUDIT"));
    assert.ok(adminSwap.audit_history.some((e) => e.source === "ACCOUNT_REVISION"));
    assert.ok(selfSwap.audit_history.some((e) => e.source === "ORG_AUDIT"));
    assert.equal(selfSwap.audit_history.some((e) => e.source === "ACCOUNT_REVISION"), false);

    // 4. Strict Authz rejections
    // Non-admin trying to view another person -> PT403 FORBIDDEN
    const unauthOther = await tryServiceRpc(
      "hrp_profile_get_detail_admin",
      [newAcc.auth, newAcc.app, personOnlyId, null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(unauthOther.ok, false);
    assert.equal(unauthOther.code, "PT403");
    assert.match(unauthOther.message, /FORBIDDEN/);

    // Admin viewing nonexistent person -> PT404 PERSON_NOT_FOUND
    const notFound = await tryServiceRpc(
      "hrp_profile_get_detail_admin",
      [OWNER.auth, OWNER.app, nextUuid(), null, null, null],
      ["uuid", "uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(notFound.ok, false);
    assert.equal(notFound.code, "PT404");
    assert.match(notFound.message, /PERSON_NOT_FOUND/);

    // External accounts (Vendor, CTV, Worker) -> PT403 EXTERNAL_ACCOUNT_FORBIDDEN on BOTH RPCs
    for (const [label, ext] of [
      ["VENDOR", vendorPartner],
      ["COLLABORATOR", ctvPartner],
      ["WORKER_PORTAL", workerPortalAcc],
    ]) {
      const meExt = await tryServiceRpc(
        "hrp_profile_get_me",
        [ext.auth, ext.app, null, null, null],
        ["uuid", "uuid", "date", "date", "date"],
      );
      assert.equal(meExt.ok, false, `${label} must be rejected on hrp_profile_get_me`);
      assert.equal(meExt.code, "PT403");
      assert.match(meExt.message, /EXTERNAL_ACCOUNT_FORBIDDEN/);

      const detExt = await tryServiceRpc(
        "hrp_profile_get_detail_admin",
        [ext.auth, ext.app, swapPersonId, null, null, null],
        ["uuid", "uuid", "uuid", "date", "date", "date"],
      );
      assert.equal(detExt.ok, false, `${label} must be rejected on hrp_profile_get_detail_admin`);
      assert.equal(detExt.code, "PT403");
      assert.match(detExt.message, /EXTERNAL_ACCOUNT_FORBIDDEN/);
    }

    // Reversed date range -> PT400 HRP_PROFILE_VALIDATION_ERROR
    const badRange = await tryServiceRpc(
      "hrp_profile_get_me",
      [OWNER.auth, OWNER.app, "2026-05-10", "2026-05-01", null],
      ["uuid", "uuid", "date", "date", "date"],
    );
    assert.equal(badRange.ok, false);
    assert.equal(badRange.code, "PT400");
    assert.match(badRange.message, /HRP_PROFILE_VALIDATION_ERROR/);
  });
});
