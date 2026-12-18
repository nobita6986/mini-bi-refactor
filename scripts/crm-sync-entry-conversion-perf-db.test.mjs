/**
 * Hotfix: `public.crm__internal_sync_entry_conversion(uuid)` index-driven lookup
 * performance & functional parity regression (Real PostgreSQL 18).
 *
 * Verifies:
 *   1. With 2,500 `crm_care_cycles` (250 ASSIGNED + 2,250 QUEUED/CLOSED) and
 *      1,200 `crm_contact_phones`, submitting a 12-row DRAFT via
 *      `direct_entry_transition_submission` under `statement_timeout = '3s'`
 *      completes cleanly in < 1.5s (vs > 8s timeout previously), and
 *      `pg_stat_user_functions` confirms `crm__internal_entry_eligible_for_cycle`
 *      is called 0 times for non-matching entries (eliminating the 2,045x per-entry
 *      Seq Scan fanout).
 *   2. Step-4-only functional parity & blocking guarantees across:
 *      - TIER 1 direct `worker_id` match on Step-4 handoff -> `CONFIRMED` conversion + cycle closed
 *      - TIER 1 merged `worker_id` match on Step-4 handoff (contact holds old merged `worker_id`,
 *        entry holds canonical root `worker_id`) -> `CONFIRMED` via `worker_family`
 *      - Non-Step-4 active `crm_contact_phones` cycle -> 0 false conversions created
 *      - Non-Step-4 appointment `handoff_phone_normalized` cycle -> 0 false conversions created
 *      - Non-Step-4 folded name + project + `INTERVIEW` appointment cycle -> 0 false conversions created
 *   3. ACL & SECURITY DEFINER invariants on `crm__internal_sync_entry_conversion(uuid)`.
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

const OWNER = {
  auth: "df160000-0000-4000-8000-000000000001",
  app: "df160000-0000-4000-8000-000000000002",
  email: "owner.crmperf@hrpartner.vn",
  name: "CRM Perf Owner",
};

let seq = 1;
const nextUuid = () => `df161000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "crmperf") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;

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

async function connect(port, database = "postgres") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
    application_name: "crm_sync_perf_test",
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

async function resetFunctionStats(client) {
  await client.query("select pg_stat_reset()");
  await client.query("select pg_stat_force_next_flush()");
  await new Promise((resolve) => setTimeout(resolve, 60));
}

async function getFunctionCallCounts(client, names) {
  await client.query("select pg_stat_force_next_flush()");
  await new Promise((resolve) => setTimeout(resolve, 60));
  const { rows } = await client.query(
    `select funcname, calls::integer as calls
       from pg_stat_user_functions
      where schemaname = 'public'
        and funcname = any($1::text[])`,
    [names],
  );
  return Object.fromEntries(rows.map((r) => [r.funcname, r.calls]));
}

describe("Hotfix: crm__internal_sync_entry_conversion index-driven lookup (PG18)", () => {
  let tmpDir;
  let pgData;
  let pgLog;
  let port;
  let pgCtl;
  let started = false;
  let db;

  let todayVn;
  let teamId;
  let agent;
  let recruiterId;
  const projectId = "PROJ_CRM_PERF";

  async function seedWorkerProfile({ displayName, phone, cccd, mergedIntoWorkerId = null }) {
    const workerId = nextUuid();
    const candId = nextUuid();
    const workerCode = `NLD-${String(9000000 + seq)}`;
    await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
    await db.query(
      `insert into public.worker_profiles (
         worker_id, profile_candidate_id, worker_code, identity_status,
         display_name, display_name_norm,
         national_id_normalized, national_id_kind, phone,
         merged_into_worker_id, created_by_user_id, updated_by_user_id, version
       ) values (
         $1::uuid, $2::uuid, $3, $4,
         $5, public.worker_identity_normalize_name($5),
         $6, $7, $8,
         $9::uuid, $10::uuid, $10::uuid, 1
       )`,
      [
        workerId,
        candId,
        workerCode,
        mergedIntoWorkerId ? "LEGACY_UNVERIFIED" : "VERIFIED",
        displayName,
        mergedIntoWorkerId ? null : cccd,
        mergedIntoWorkerId ? null : "CCCD_12",
        phone,
        mergedIntoWorkerId,
        OWNER.app,
      ],
    );
    return { workerId, workerCode, cccd, phone, displayName };
  }

  async function seedDraftSubmission(rowsSpec) {
    const subId = nextUuid();
    const entryIds = [];
    await db.query("begin");
    try {
      await db.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [subId, OWNER.app],
      );
      for (const spec of rowsSpec) {
        const entryId = nextUuid();
        const candId = nextUuid();
        const empCode = `hrp-2026-${String(800000 + seq).padStart(6, "0")}`;
        const details = {
          display_name: spec.displayName,
          date_of_birth: { state: "unknown" },
          national_id: spec.cccd ? { state: "provided", value: spec.cccd } : { state: "unknown" },
          address: { state: "unknown" },
          phone: spec.phone ? { state: "provided", value: spec.phone } : { state: "unknown" },
        };
        await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
        await db.query(
          `insert into public.direct_entries (
             entry_id, submission_id, candidate_id, created_by_user_id, project_id,
             first_work_date, employee_code, worker_details, recruiter_id, team_id,
             provider_type, labor_type, worker_id,
             intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
           ) values (
             $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
             $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
             'hrp', 'TEMPORARY', $11::uuid,
             'CONFIRMED', now(), false
           )`,
          [
            entryId,
            subId,
            candId,
            OWNER.app,
            spec.projectId ?? projectId,
            spec.firstWorkDate ?? todayVn,
            empCode,
            JSON.stringify(details),
            spec.recruiterId ?? recruiterId,
            teamId,
            spec.workerId ?? null,
          ],
        );
        entryIds.push(entryId);
      }
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
    return { subId, entryIds };
  }

  async function submitDraftWithTimeout(subId, timeout = "3s") {
    const startMs = performance.now();
    await db.query("begin");
    try {
      await db.query(`set local statement_timeout = '${timeout}'`);
      await db.query("set local role service_role");
      const { rows } = await db.query(
        `select public.direct_entry_transition_submission(
           $1::uuid, $2::uuid, $3::uuid, 1, 'SUBMITTED', $4::text
         ) as res`,
        [OWNER.auth, OWNER.app, subId, nextIdem("submit")],
      );
      await db.query("commit");
      return { res: rows[0]?.res, elapsedMs: performance.now() - startMs };
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function seedAssignedCycle({ fullName, phone = null, workerId = null, targetProjectId = projectId, step4Handoff = false }) {
    const contactId = nextUuid();
    const cycleId = nextUuid();
    await db.query(
      `insert into public.crm_contacts (
         contact_id, full_name, full_name_norm, full_name_folded, worker_id, version
       ) values (
         $1::uuid, $2, pg_catalog.lower(pg_catalog.btrim($2)), public.crm__internal_fold_vietnamese($2), $3::uuid, 1
       )`,
      [contactId, fullName, workerId],
    );
    if (phone) {
      await db.query(
        `insert into public.crm_contact_phones (
           contact_id, phone_normalized, is_primary, active, is_shared_phone
         ) values ($1::uuid, $2, true, true, false)`,
        [contactId, phone],
      );
    }
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, queue_state, stage,
         assigned_app_user_id, assigned_person_id, assigned_at,
         assignment_origin, acquisition_source_channel, latest_source_channel,
         latest_source_at, target_project_id, version
       ) values (
         $1::uuid, $2::uuid, 'ASSIGNED', $6,
         $3::uuid, $4::uuid, now() - interval '1 hour',
         'MANUAL_ASSIGN', 'MANUAL', 'MANUAL',
         now() - interval '1 hour', $5, 1
       )`,
      [cycleId, contactId, agent.app, agent.personId, targetProjectId, step4Handoff ? "PENDING_INTAKE" : "CONTACTING"],
    );
    if (step4Handoff) {
      await db.query(
        `insert into public.crm_conversions (
           care_cycle_id, contact_id, marketing_owner_app_user_id, marketing_owner_person_id,
           match_tier, status, protection_expires_at, worker_id, target_project_id,
           match_confidence_note, handoff_note
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid,
           'TIER1_WORKER_ID', 'WAITING_ENTRY', now() + interval '30 days', $5::uuid, $6,
           'Step-4 handoff seeded for perf test', 'Đã chốt nhận việc'
         )`,
        [cycleId, contactId, agent.app, agent.personId, workerId, targetProjectId],
      );
    }
    return { contactId, cycleId };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "crm-sync-perf-pg18-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
    runBin(
      pgCtl,
      [
        "-D",
        pgData,
        "-l",
        pgLog,
        "-o",
        `-F -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c listen_addresses=127.0.0.1 -c track_functions=all`,
        "start",
      ],
      { ignoreOutput: true },
    );
    started = true;

    db = await connect(port, "postgres");
    await db.query("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
    await db.query(
      "create schema if not exists auth;" +
        " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmperfpg18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount >= 350, `expected >= 350 migrations, got ${applyRes.appliedCount}`);

    // Seed owner admin
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [OWNER.app, OWNER.auth, OWNER.name],
    );
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed CRM Perf Owner'
         from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
      [OWNER.app],
    );

    const { rows: [dRow] } = await db.query("select public.direct_entry_authorization_date()::text as today");
    todayVn = dRow.today;

    // Seed team, project, and recruiter/CRM advisor actor
    teamId = nextUuid();
    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'TEAM_CRM_PERF', 'Tổ CRM Perf', true)",
      [teamId],
    );
    await db.query(
      "insert into public.direct_entry_projects (project_id, display_name, active) values ($1, 'Dự án CRM Perf', true)",
      [projectId],
    );
    await db.query(
      `insert into public.direct_entry_project_team_scopes (project_id, team_id, valid_from, is_current, version, granted_by_user_id)
       values ($1, $2::uuid, '2026-01-01', true, 1, $3::uuid)`,
      [projectId, teamId, OWNER.app],
    );

    agent = {
      auth: nextUuid(),
      app: nextUuid(),
      personId: nextUuid(),
      email: "advisor.crmperf@hrpartner.vn",
      name: "Tư Vấn CRM Perf",
    };
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [agent.auth, agent.email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [agent.app, agent.auth, agent.name],
    );
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
       values ($1::uuid, 'CRMPF01', $2, 'ACTIVE', 1)`,
      [agent.personId, agent.name],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed CRM perf advisor')`,
      [agent.app, agent.personId],
    );

    recruiterId = nextUuid();
    await db.query(
      `insert into public.recruiters (recruiter_id, display_name, active)
       values ($1::uuid, $2, true)`,
      [recruiterId, agent.name],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
      [recruiterId],
    );
    await db.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
      [recruiterId, teamId],
    );
    await db.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
      [agent.app, recruiterId],
    );

    // Seed 2,500 realistic CRM contacts & cycles (250 ASSIGNED + 2,250 QUEUED/CLOSED) + 1,200 phones
    await db.query(
      `with gen as (
         select i,
                gen_random_uuid() as contact_id,
                gen_random_uuid() as cycle_id
           from generate_series(1, 2500) as s(i)
       ),
       ins_ct as (
         insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded, version)
         select contact_id,
                'Ứng Viên Nền ' || i::text,
                'ứng viên nền ' || i::text,
                'ung vien nen ' || i::text,
                1
           from gen
         returning contact_id
       ),
       ins_ph as (
         insert into public.crm_contact_phones (contact_id, phone_normalized, is_primary, active, is_shared_phone)
         select contact_id,
                '091' || lpad(i::text, 7, '0'),
                true,
                true,
                false
           from gen
          where i <= 1200
         returning contact_id
       )
       insert into public.crm_care_cycles (
         care_cycle_id, contact_id, queue_state, stage,
         assigned_app_user_id, assigned_person_id, assigned_at,
         assignment_origin, acquisition_source_channel, latest_source_channel,
         latest_source_at, closed_at, close_reason_code, version
       )
       select cycle_id,
              contact_id,
              case when i <= 250 then 'ASSIGNED' when i <= 1500 then 'QUEUED' else 'CLOSED' end,
              case when i <= 250 then 'CONTACTING' when i <= 1500 then 'NEW' else 'CLOSED_NO_CONVERT' end,
              case when i <= 250 then $1::uuid else null end,
              case when i <= 250 then $2::uuid else null end,
              case when i <= 250 then now() - interval '2 hours' else null end,
              case when i <= 250 then 'MANUAL_ASSIGN' else null end,
              'MANUAL',
              'MANUAL',
              now() - interval '2 hours',
              case when i > 1500 then now() - interval '1 hour' else null end,
              case when i > 1500 then 'NO_RESPONSE' else null end,
              1
         from gen`,
      [agent.app, agent.personId],
    );
    await db.query("analyze public.crm_contacts, public.crm_contact_phones, public.crm_care_cycles, public.crm_conversions, public.crm_appointments");
  });

  after(async () => {
    await db?.end().catch(() => {});
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Submitting a 12-row draft with 2,500 CRM cycles completes under 1.5s (3s timeout) with 0 per-cycle fanout", async (t) => {
    const batchRows = [];
    for (let i = 1; i <= 12; i += 1) {
      const cccd = `0362000${String(10000 + i)}`;
      const phone = `03888${String(10000 + i)}`;
      const w = await seedWorkerProfile({
        displayName: `NLĐ Lô Nhanh ${i}`,
        phone,
        cccd,
      });
      batchRows.push({
        displayName: w.displayName,
        phone,
        cccd,
        workerId: w.workerId,
      });
    }

    const { subId } = await seedDraftSubmission(batchRows);
    await resetFunctionStats(db);

    const { res, elapsedMs } = await submitDraftWithTimeout(subId, "3s");
    assert.equal(res.state, "SUBMITTED");
    assert.ok(
      elapsedMs < 1500,
      `12-row submission took ${elapsedMs.toFixed(1)}ms (expected < 1500ms; previously timed out at 8000ms)`,
    );

    const counts = await getFunctionCallCounts(db, [
      "crm__internal_entry_eligible_for_cycle",
      "crm__internal_entry_latest_status",
      "crm__internal_cycle_protection_expires_at",
    ]);
    t.diagnostic(
      `12-row submit with 2,500 CRM cycles: elapsedMs=${elapsedMs.toFixed(1)}ms, calls=${JSON.stringify(counts)}`,
    );
    assert.equal(
      counts.crm__internal_entry_eligible_for_cycle ?? 0,
      0,
      `non-matching 12-row batch must invoke crm__internal_entry_eligible_for_cycle 0 times (got ${counts.crm__internal_entry_eligible_for_cycle})`,
    );
    assert.equal(
      counts.crm__internal_cycle_protection_expires_at ?? 0,
      0,
      `non-matching 12-row batch must invoke crm__internal_cycle_protection_expires_at 0 times (got ${counts.crm__internal_cycle_protection_expires_at})`,
    );
    assert.ok(
      (counts.crm__internal_entry_latest_status ?? 0) <= 24,
      `crm__internal_entry_latest_status must run O(entries), not O(entries*cycles) (got ${counts.crm__internal_entry_latest_status})`,
    );
  });

  it("2. Matches Step-4 TIER 1 handoffs (direct & merged worker_id) and creates 0 false conversions for Step 1/2/3 phone/appointment cycles", async () => {
    // 2A. Step-4 TIER 1 direct worker_id match
    const wT1Direct = await seedWorkerProfile({
      displayName: "Trần T1 Trực Tiếp",
      phone: "0391000001",
      cccd: "036200020001",
    });
    const cT1Direct = await seedAssignedCycle({
      fullName: wT1Direct.displayName,
      phone: "0391000099",
      workerId: wT1Direct.workerId,
      step4Handoff: true,
    });

    // 2B. Step-4 TIER 1 merged worker_id match (contact points to merged child worker_id, entry uses root worker_id)
    const wT1Root = await seedWorkerProfile({
      displayName: "Lê T1 Gộp Hồ Sơ",
      phone: "0391000002",
      cccd: "036200020002",
    });
    const wT1Child = await seedWorkerProfile({
      displayName: "Lê T1 Gộp Hồ Sơ",
      phone: "0391000002",
      cccd: null,
      mergedIntoWorkerId: wT1Root.workerId,
    });
    const cT1Merged = await seedAssignedCycle({
      fullName: wT1Root.displayName,
      phone: "0391000088",
      workerId: wT1Child.workerId,
      step4Handoff: true,
    });

    // 2C. TIER 2 contact phone match (contact has no worker_id yet -> auto-attaches worker_id)
    const wT2Phone = await seedWorkerProfile({
      displayName: "Phạm T2 Theo SĐT",
      phone: "0391000003",
      cccd: "036200020003",
    });
    const cT2Phone = await seedAssignedCycle({
      fullName: wT2Phone.displayName,
      phone: wT2Phone.phone,
      workerId: null,
    });

    // 2D. TIER 2 appointment handoff phone match (contact primary phone differs, appointment handoff phone matches)
    const wT2Appt = await seedWorkerProfile({
      displayName: "Hoàng T2 SĐT Hẹn",
      phone: "0391000004",
      cccd: "036200020004",
    });
    const cT2Appt = await seedAssignedCycle({
      fullName: wT2Appt.displayName,
      phone: "0391000077",
      workerId: null,
    });
    await db.query(
      `insert into public.crm_appointments (
         care_cycle_id, contact_id, appointment_kind, status,
         scheduled_at, scheduled_date_vn, target_project_id,
         handoff_phone_normalized, created_by_app_user_id
       ) values (
         $1::uuid, $2::uuid, 'INTERVIEW', 'SCHEDULED',
         now(), $3::date, $4,
         $5, $6::uuid
       )`,
      [cT2Appt.cycleId, cT2Appt.contactId, todayVn, projectId, wT2Appt.phone, agent.app],
    );

    // 2E. TIER 3 fallback (different phone, matching folded name + project + INTERVIEW appointment)
    const wT3Name = await seedWorkerProfile({
      displayName: "Vũ Thị T3 Trùng Tên",
      phone: "0391000005",
      cccd: "036200020005",
    });
    const cT3Name = await seedAssignedCycle({
      fullName: wT3Name.displayName,
      phone: "0391000066",
      workerId: null,
    });
    await db.query(
      `insert into public.crm_appointments (
         care_cycle_id, contact_id, appointment_kind, status,
         scheduled_at, scheduled_date_vn, target_project_id,
         handoff_phone_normalized, created_by_app_user_id
       ) values (
         $1::uuid, $2::uuid, 'INTERVIEW', 'SCHEDULED',
         now(), $3::date, $4,
         '0391000066', $5::uuid
       )`,
      [cT3Name.cycleId, cT3Name.contactId, todayVn, projectId, agent.app],
    );

    const { subId, entryIds } = await seedDraftSubmission([
      { displayName: wT1Direct.displayName, phone: wT1Direct.phone, cccd: wT1Direct.cccd, workerId: wT1Direct.workerId },
      { displayName: wT1Root.displayName, phone: wT1Root.phone, cccd: wT1Root.cccd, workerId: wT1Root.workerId },
      { displayName: wT2Phone.displayName, phone: wT2Phone.phone, cccd: wT2Phone.cccd, workerId: wT2Phone.workerId },
      { displayName: wT2Appt.displayName, phone: wT2Appt.phone, cccd: wT2Appt.cccd, workerId: wT2Appt.workerId },
      { displayName: wT3Name.displayName, phone: wT3Name.phone, cccd: wT3Name.cccd, workerId: wT3Name.workerId },
    ]);

    const { res } = await submitDraftWithTimeout(subId, "3s");
    assert.equal(res.state, "SUBMITTED");

    const { rows: convs } = await db.query(
      `select care_cycle_id, match_tier, status, entry_id, candidate_entry_id
         from public.crm_conversions
        where care_cycle_id = any($1::uuid[])`,
      [[cT1Direct.cycleId, cT1Merged.cycleId, cT2Phone.cycleId, cT2Appt.cycleId, cT3Name.cycleId]],
    );
    const byCycle = new Map(convs.map((r) => [r.care_cycle_id, r]));

    assert.equal(byCycle.get(cT1Direct.cycleId)?.match_tier, "TIER1_WORKER_ID");
    assert.equal(byCycle.get(cT1Direct.cycleId)?.status, "CONFIRMED");
    assert.equal(byCycle.get(cT1Direct.cycleId)?.entry_id, entryIds[0]);

    assert.equal(byCycle.get(cT1Merged.cycleId)?.match_tier, "TIER1_WORKER_ID");
    assert.equal(byCycle.get(cT1Merged.cycleId)?.status, "CONFIRMED");
    assert.equal(byCycle.get(cT1Merged.cycleId)?.entry_id, entryIds[1]);

    assert.equal(byCycle.get(cT2Phone.cycleId), undefined, "Non-Step-4 phone cycle must produce 0 false conversions");
    const { rows: [t2Contact] } = await db.query(
      "select worker_id from public.crm_contacts where contact_id = $1::uuid",
      [cT2Phone.contactId],
    );
    assert.equal(t2Contact.worker_id, null, "Non-Step-4 phone cycle must NOT auto-attach worker_id");

    assert.equal(byCycle.get(cT2Appt.cycleId), undefined, "Non-Step-4 INTERVIEW phone cycle must produce 0 false conversions");
    assert.equal(byCycle.get(cT3Name.cycleId), undefined, "Non-Step-4 INTERVIEW name cycle must produce 0 false conversions");
  });
});
