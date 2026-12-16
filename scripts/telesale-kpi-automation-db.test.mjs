/**
 * Real PostgreSQL 18 Integration Test: Automated Telesale KPI Engine (Migration #362)
 *
 * Verifies end-to-end:
 *   1. Automatic Post-Hire Care Task generation (D+1/D+3/D+7/D+10, Sunday-aware),
 *      QLDA early-warning notification on AT_RISK/ISSUE, OFF auto-cancellation,
 *      and strict self-isolation between Telesale operators.
 *   2. Exact 6-criteria Work KPI math (proportional & all-or-nothing lead handling,
 *      unified deduplicated hire conversion rate excluding 0-KPI temporary loans,
 *      21:00 interview confirmation, D+1 / D+3-7-10 task scores, attendance late/early
 *      discipline with approved leave/explanation exemptions, and daily hire bonus >10).
 *   3. Labor KPI Commission (FLAT_ALL & PROGRESSIVE), Rollout Stage transition
 *      (SHADOW_TRIAL -> PARALLEL_PAYROLL linked to recruiter_payroll_kpi_snapshots),
 *      transparent adjustments, serious violation forfeiture (Clauses a/b/c/d), and
 *      LOCKED/APPROVED snapshot immutability.
 *   4. Quarterly Work KPI bonus, 3-Month LCB progression (with step-down rule when
 *      Work KPI < 85), Annual bonus, and exact Excel 13th-Month Salary formula
 *      (LCB 6,000,000 * N 0.5 * K 150% = 4,500,000 VND) + cron recompute RPC.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import pg from "pg";
import { runMigrationApply } from "./lib/migration-validation.mjs";

const { Client } = pg;
const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

function binary(name) {
  const binDir =
    process.env.P3_1_W02A_PG_BIN ??
    (process.platform === "win32" ? "C:\\Program Files\\PostgreSQL\\18\\bin" : "");
  const candidate = binDir
    ? path.join(binDir, `${name}${process.platform === "win32" ? ".exe" : ""}`)
    : name;
  const r = spawnSync(candidate, ["--version"], { encoding: "utf8", windowsHide: true });
  return r.error ? null : candidate;
}

function runBin(bin, args, opts = {}) {
  const r = spawnSync(bin, args, {
    encoding: "utf8",
    windowsHide: true,
    stdio: opts.ignoreOutput ? "ignore" : "pipe",
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(
      `${path.basename(bin)} failed (${r.status}): ${(r.stderr || r.stdout || "").trim()}`,
    );
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function connect(port, database = "postgres") {
  const c = new Client({ host: "127.0.0.1", port, user: "postgres", database });
  await c.connect();
  return c;
}

let seq = 0;
function nextUuid() {
  seq += 1;
  return `df170000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
}

const OWNER = {
  auth: "df17aaaa-0000-4000-8000-000000000001",
  app: "df17bbbb-0000-4000-8000-000000000001",
  email: "owner.tskpi@hrpartner.vn",
  name: "Giám Đốc KPI Test",
};

describe("Telesale KPI Automation Phase 1 — Real PostgreSQL 18", () => {
  let tmpDir;
  let pgData;
  let pgLog;
  let port;
  let pgCtl;
  let started = false;
  let db;

  let teamId;
  const projectId = "PROJ_TS_KPI";
  let thong;
  let huy;
  let qlda;

  async function rpc(fn, sqlArgs, params) {
    await db.query("begin");
    try {
      await db.query("set local role service_role");
      const { rows } = await db.query(`select public.${fn}(${sqlArgs}) as res`, params);
      await db.query("commit");
      return rows[0]?.res;
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function seedStaff({ name, email, empCode, joinedOn, isTelesale = false }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const recruiterId = nextUuid();

    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [app, auth, name],
    );
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
       values ($1::uuid, $2, $3, $4::date, 'ACTIVE', 1)`,
      [personId, empCode, name, joinedOn],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed KPI staff')`,
      [app, personId],
    );
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, $2, true)",
      [recruiterId, name],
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
      [app, recruiterId],
    );
    if (isTelesale) {
      await db.query(
        `insert into public.crm_agent_dispatch_weights (app_user_id, allocation_weight, auto_dispatch_enabled, is_telesale, version)
         values ($1::uuid, 1.00, true, true, 1)`,
        [app],
      );
    }
    return { auth, app, personId, recruiterId, name, empCode };
  }

  async function seedConfirmedEntry({
    ownerStaff,
    displayName,
    cccd,
    phone,
    firstWorkDate,
    countsForKpi = true,
    homeEntryId = null,
  }) {
    const workerId = nextUuid();
    const profCandId = nextUuid();
    const entryCandId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const workerCode = `NLD-${String(8000000 + seq)}`;
    const empCode = `hrp-2026-${String(900000 + seq).padStart(6, "0")}`;

    await db.query("begin");
    try {
      await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid), ($2::uuid)", [
        profCandId,
        entryCandId,
      ]);
      await db.query(
        `insert into public.worker_profiles (
           worker_id, profile_candidate_id, worker_code, identity_status,
           display_name, display_name_norm, national_id_normalized, national_id_kind,
           phone, created_by_user_id, updated_by_user_id, version
         ) values (
           $1::uuid, $2::uuid, $3, 'VERIFIED',
           $4, public.worker_identity_normalize_name($4), $5, 'CCCD_12',
           $6, $7::uuid, $7::uuid, 1
         )`,
        [workerId, profCandId, workerCode, displayName, cccd, phone, OWNER.app],
      );
      await db.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [subId, OWNER.app],
      );
      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at, transfer_activation_pending,
           assignment_kind, loan_home_entry_id, counts_for_recruitment_kpi
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
           $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
           'hrp', 'TEMPORARY', $11::uuid,
           'CONFIRMED', now(), false,
           $12, $13::uuid, $14
         )`,
        [
          entryId,
          subId,
          entryCandId,
          OWNER.app,
          projectId,
          firstWorkDate,
          empCode,
          JSON.stringify({
            display_name: displayName,
            date_of_birth: { state: "unknown" },
            national_id: { state: "provided", value: cccd },
            address: { state: "unknown" },
            phone: { state: "provided", value: phone },
          }),
          ownerStaff.recruiterId,
          teamId,
          workerId,
          homeEntryId ? "TEMPORARY_LOAN" : "STANDARD",
          homeEntryId,
          countsForKpi,
        ],
      );
      await db.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid",
        [subId],
      );
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }
    return { entryId, workerId, subId };
  }

  async function seedLeadForDay({ ownerStaff, fullName, phone, assignedAtIso, handled = true }) {
    const contactId = nextUuid();
    const cycleId = nextUuid();
    await db.query(
      `insert into public.crm_contacts (contact_id, full_name, full_name_norm, full_name_folded, version)
       values ($1::uuid, $2, lower(btrim($2)), public.crm__internal_fold_vietnamese($2), 1)`,
      [contactId, fullName],
    );
    await db.query(
      "insert into public.crm_contact_phones (contact_id, phone_normalized, is_primary, active, is_shared_phone) values ($1::uuid, $2, true, true, false)",
      [contactId, phone],
    );
    await db.query(
      `insert into public.crm_care_cycles (
         care_cycle_id, contact_id, queue_state, stage,
         assigned_app_user_id, assigned_person_id, assigned_at, first_attempt_at,
         assignment_origin, acquisition_source_channel, latest_source_channel,
         latest_source_at, target_project_id, version
       ) values (
         $1::uuid, $2::uuid, 'ASSIGNED', 'CONTACTING',
         $3::uuid, $4::uuid, $5::timestamptz, $6::timestamptz,
         'WEIGHTED_AUTO_DISPATCH', 'FACEBOOK', 'FACEBOOK',
         $5::timestamptz, $7, 1
       )`,
      [
        cycleId,
        contactId,
        ownerStaff.app,
        ownerStaff.personId,
        assignedAtIso,
        handled ? assignedAtIso : null,
        projectId,
      ],
    );
    await db.query(
      `insert into public.crm_assignment_events (care_cycle_id, event_kind, to_app_user_id, actor_app_user_id, created_at)
       values ($1::uuid, 'WEIGHTED_AUTO_ASSIGN', $2::uuid, $3::uuid, $4::timestamptz)`,
      [cycleId, ownerStaff.app, OWNER.app, assignedAtIso],
    );
    return { contactId, cycleId };
  }

  async function seedCheckin({ staff, businessDate, hhmmVn, seqInDay }) {
    const capturedIso = `${businessDate}T${hhmmVn}:00+07:00`;
    await db.query(
      `insert into public.attendance_checkins (
         app_user_id, business_date, sequence_in_day,
         latitude, longitude, accuracy_meters,
         device_claimed_at, captured_at, received_at,
         time_source, time_verified, sync_delay_seconds,
         idempotency_key, request_fingerprint,
         photo_storage_key, photo_sha256, photo_size_bytes, photo_mime_type
       ) values (
         $1::uuid, $2::date, $3,
         21.0285, 105.8542, 12.0,
         $4::timestamptz, $4::timestamptz, greatest($4::timestamptz, now()),
         'DEVICE_CLOCK_UNVERIFIED', false, 0,
         gen_random_uuid(), repeat('a', 64),
         'attendance/test.jpg', repeat('b', 64), 1024, 'image/jpeg'
       )`,
      [staff.app, businessDate, seqInDay, capturedIso],
    );
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "telesale-kpi-pg18-"));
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
        `-F -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c listen_addresses=127.0.0.1`,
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
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "tskpi18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount >= 362, `expected >= 362 migrations, got ${applyRes.appliedCount}`);

    // Seed Owner Admin
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [OWNER.app, OWNER.auth, OWNER.name],
    );
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed KPI Owner'
         from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
      [OWNER.app],
    );

    teamId = nextUuid();
    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'TEAM_TS_KPI', 'Tổ Telesale KPI', true)",
      [teamId],
    );
    await db.query(
      "insert into public.direct_entry_projects (project_id, display_name, active) values ($1, 'Dự án KPI Test', true)",
      [projectId],
    );
    await db.query(
      `insert into public.direct_entry_project_team_scopes (project_id, team_id, valid_from, is_current, version, granted_by_user_id)
       values ($1, $2::uuid, '2026-01-01', true, 1, $3::uuid)`,
      [projectId, teamId, OWNER.app],
    );

    thong = await seedStaff({
      name: "Dương Văn Thông",
      email: "thong.kpi@hrpartner.vn",
      empCode: "HRP0056",
      joinedOn: "2025-01-10",
      isTelesale: true,
    });
    huy = await seedStaff({
      name: "Vũ Quang Huy",
      email: "huy.kpi@hrpartner.vn",
      empCode: "HRP0057",
      joinedOn: "2026-07-01",
      isTelesale: true,
    });
    qlda = await seedStaff({
      name: "QLDA Dự Án KPI",
      email: "qlda.kpi@hrpartner.vn",
      empCode: "HRP0099",
      joinedOn: "2025-01-01",
      isTelesale: false,
    });
    await db.query(
      `insert into public.direct_entry_project_manager_assignments (
         project_id, manager_recruiter_id, valid_from, is_current
       ) values ($1, $2::uuid, '2026-01-01', true)`,
      [projectId, qlda.recruiterId],
    );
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

  it("1. Auto-generates D+1/D+3/D+7/D+10 care tasks, alerts QLDA on AT_RISK, auto-cancels on OFF, and enforces self-isolation", async () => {
    // 2026-10-03 is Saturday -> D+1 working day skips Sunday 2026-10-04 -> 2026-10-05 (Mon)
    const entry = await seedConfirmedEntry({
      ownerStaff: thong,
      displayName: "Nguyễn Thị Hậu Tuyển",
      cccd: "036200030001",
      phone: "0392000001",
      firstWorkDate: "2026-10-03",
    });

    const listed = await rpc(
      "crm_post_hire_list_tasks_v1",
      "$1::uuid, $2::uuid, null::uuid, 'ALL', null::date, null::date, 20",
      [thong.auth, thong.app],
    );
    const entryTasks = listed.items.filter((t) => t.entry_id === entry.entryId);
    assert.equal(entryTasks.length, 4, "must auto-generate exactly 4 post-hire milestones");
    const byCode = new Map(entryTasks.map((t) => [t.milestone_code, t]));
    assert.equal(byCode.get("D1_ONBOARD_REVIEW").due_date, "2026-10-05", "D+1 skips Sunday");
    assert.equal(byCode.get("D3_CHECKIN").due_date, "2026-10-07");
    assert.equal(byCode.get("D7_CHECKIN").due_date, "2026-10-12");
    assert.equal(byCode.get("D10_CHECKIN").due_date, "2026-10-15");

    // Huy CANNOT view or complete Thông's tasks
    await assert.rejects(
      rpc(
        "crm_post_hire_list_tasks_v1",
        "$1::uuid, $2::uuid, $3::uuid, 'ALL', null::date, null::date, 20",
        [huy.auth, huy.app, thong.app],
      ),
      (err) => err?.code === "42501",
      "Telesale operator must not read peer post-hire tasks",
    );

    const d1Task = byCode.get("D1_ONBOARD_REVIEW");
    await assert.rejects(
      rpc(
        "crm_post_hire_complete_task_v1",
        "$1::uuid, $2::uuid, $3::uuid, 'STABLE', 5, 'hack', 1",
        [huy.auth, huy.app, d1Task.task_id],
      ),
      (err) => err?.code === "42501",
      "Telesale operator must not complete peer post-hire tasks",
    );

    // Thông completes D+1 with AT_RISK -> QLDA receives POST_HIRE_AT_RISK_ALERT
    const doneRes = await rpc(
      "crm_post_hire_complete_task_v1",
      "$1::uuid, $2::uuid, $3::uuid, 'AT_RISK', 3, 'NLĐ phản ánh ca đêm hơi nặng', 1",
      [thong.auth, thong.app, d1Task.task_id],
    );
    assert.ok(["COMPLETED", "OVERDUE_COMPLETED"].includes(doneRes.task.status));

    const { rows: alerts } = await db.query(
      "select kind, project_id, title from public.crm_notifications where recipient_app_user_id = $1::uuid and kind = 'POST_HIRE_AT_RISK_ALERT'",
      [qlda.app],
    );
    assert.equal(alerts.length, 1, "QLDA must receive early-warning alert on AT_RISK check-in");
    assert.equal(alerts[0].project_id, projectId);

    // Worker initial ON event (v1), then goes OFF (v2) -> remaining PENDING tasks auto-cancel
    await db.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, version, actor_user_id, reason_id
       ) values (
         $1::uuid, 'ON', '2026-10-03', 1, $2::uuid,
         (select reason_id from public.direct_entry_restricted_reasons limit 1)
       )`,
      [entry.entryId, OWNER.app],
    );
    await db.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, leave_date, leave_reason_text, version, actor_user_id, reason_id
       ) values (
         $1::uuid, 'OFF', '2026-10-06', '2026-10-06', 'Nghỉ việc cá nhân', 2, $2::uuid,
         (select reason_id from public.direct_entry_restricted_reasons limit 1)
       )`,
      [entry.entryId, OWNER.app],
    );

    const { rows: remaining } = await db.query(
      "select milestone_code, status, cancelled_reason from public.crm_post_hire_care_tasks where entry_id = $1::uuid order by milestone_code",
      [entry.entryId],
    );
    const remMap = new Map(remaining.map((r) => [r.milestone_code, r]));
    assert.equal(remMap.get("D3_CHECKIN").status, "AUTO_CANCELLED");
    assert.equal(remMap.get("D3_CHECKIN").cancelled_reason, "WORKER_OFFBOARDED");
    assert.equal(remMap.get("D7_CHECKIN").status, "AUTO_CANCELLED");
    assert.equal(remMap.get("D10_CHECKIN").status, "AUTO_CANCELLED");
  });

  it("2. Computes exact 6-criteria Work KPI, daily hire bonus (>10), labor commission (10-20 = 150k FLAT_ALL), and attendance exemptions", async () => {
    // Use historical month 2026-09 (clean isolated month)
    // Seed 10 leads assigned to Thông on 2026-09-01: 9 handled, 1 unhandled -> 90% -> 27.00/30
    for (let i = 1; i <= 10; i += 1) {
      await seedLeadForDay({
        ownerStaff: thong,
        fullName: `Lead Tháng Chín ${i}`,
        phone: `03930000${String(i).padStart(2, "0")}`,
        assignedAtIso: "2026-09-01T09:00:00+07:00",
        handled: i <= 9,
      });
    }

    // Seed 11 CONFIRMED hires on 2026-09-01 (>10 hires on same day -> daily bonus +5pt & +300,000 VND!)
    // + 1 additional hire on 2026-09-02 = total 12 hires (all stay ON >= 10 working days)
    // + 1 TEMPORARY_LOAN entry (counts_for_recruitment_kpi = false -> MUST be excluded!)
    let firstHomeEntryId = null;
    for (let i = 1; i <= 12; i += 1) {
      const e = await seedConfirmedEntry({
        ownerStaff: thong,
        displayName: `NLĐ Tháng Chín ${i}`,
        cccd: `0362000400${String(i).padStart(2, "0")}`,
        phone: `03940000${String(i).padStart(2, "0")}`,
        firstWorkDate: i <= 11 ? "2026-09-01" : "2026-09-02",
      });
      if (i === 1) firstHomeEntryId = e.entryId;
    }
    await seedConfirmedEntry({
      ownerStaff: thong,
      displayName: "NLĐ Tăng Cường 0 KPI",
      cccd: "036200040099",
      phone: "0394000099",
      firstWorkDate: "2026-09-02",
      countsForKpi: false,
      homeEntryId: firstHomeEntryId,
    });

    // Mark all 2026-09 post-hire tasks completed on time & insert on-time 21:00 interview confirmations
    await db.query(
      `update public.crm_post_hire_care_tasks
          set status = 'COMPLETED', worker_health = 'STABLE', completed_at = now(), completed_by_app_user_id = $1::uuid
        where assignee_app_user_id = $1::uuid
          and due_date between '2026-09-01' and '2026-09-30'`,
      [thong.app],
    );

    // Seed 26 working days in Sep 2026: on-time checkins (07:30, 17:00) + on-time 21:00 interview confirmation
    // EXCEPT on 2026-09-03: late arrival (08:05) -> -5pt on that day (1/26 days)
    // AND on 2026-09-04: late arrival (08:10) WITH APPROVED AM attendance_explanation -> NO penalty!
    const { rows: sepDays } = await db.query(
      `select g.d::date::text as bdate
         from generate_series('2026-09-01'::date, '2026-09-30'::date, interval '1 day') as g(d)
        where extract(dow from g.d::date) <> 0
        order by 1`,
    );
    for (const { bdate } of sepDays) {
      const inTime = bdate === "2026-09-03" ? "08:05" : bdate === "2026-09-04" ? "08:10" : "07:30";
      await seedCheckin({ staff: thong, businessDate: bdate, hhmmVn: inTime, seqInDay: 1 });
      await seedCheckin({ staff: thong, businessDate: bdate, hhmmVn: "17:00", seqInDay: 2 });
      await db.query(
        `insert into public.crm_daily_interview_confirmations (
           app_user_id, business_date, target_interview_date,
           expected_appointment_count, confirmed_appointment_count, on_time
         ) values ($1::uuid, $2::date, ($2::date + 1), 0, 0, true)`,
        [thong.app, bdate],
      );
    }
    await db.query(
      `insert into public.attendance_explanations (
         app_user_id, business_date, slot_code, slot_index, slot_label, session_code,
         target_time, grace_before_minutes, grace_after_minutes, policy_version_used,
         original_slot_status, reason, status, route_kind,
         decided_at, decided_by_app_user_id
       ) values (
         $1::uuid, '2026-09-04', 'SLOT_1', 1, 'Time 1', 'AM',
         '07:30', 15, 15, 1,
         'OUT_OF_GRACE', 'Gặp khách hàng dự án sáng sớm', 'APPROVED', 'BOD_DIRECT',
         now(), $2::uuid
       )`,
      [thong.app, OWNER.app],
    );

    const recomputed = await rpc(
      "kpi_telesale_recompute_period_v1",
      "$1::uuid, $2::uuid, '2026-09-01'::date, '2026-09-30'::date, $3::uuid",
      [OWNER.auth, OWNER.app, thong.app],
    );
    assert.equal(recomputed.computed_count, 1);
    const snap = recomputed.snapshots[0];

    assert.equal(snap.month_assigned_leads, 10);
    assert.equal(snap.month_handled_leads, 9);
    assert.equal(Number(snap.score_lead_handling), 27, "9/10 handled in PROPORTIONAL mode = 27.00");
    assert.equal(snap.month_hired_count, 12, "must exclude 0-KPI temporary loan entry");
    assert.equal(Number(snap.score_conversion_rate), 30, "12/10 >= 10% -> 30pt");
    assert.equal(Number(snap.score_interview_confirm), 5, "all working days confirmed before 21:00");
    assert.equal(Number(snap.score_post_hire_d1), 10);
    assert.equal(Number(snap.score_post_hire_10d), 15);
    assert.equal(Number(snap.daily_bonus_points_sum), 5, "11 hires (>10) on 2026-09-01 grants +5pt");
    assert.equal(Number(snap.daily_bonus_vnd_sum), 300000, "11 hires (>10) grants +300,000 VND");

    // Verify 2026-09-03 was penalized (-5 -> 5/10) while 2026-09-04 was exempted (10/10)
    const d03 = await rpc(
      "kpi_telesale_get_daily_detail_v1",
      "$1::uuid, $2::uuid, '2026-09-03'::date, $3::uuid",
      [thong.auth, thong.app, thong.app],
    );
    assert.equal(d03.snapshot.late_arrival_flag, true);
    assert.equal(Number(d03.snapshot.score_discipline), 5);

    const d04 = await rpc(
      "kpi_telesale_get_daily_detail_v1",
      "$1::uuid, $2::uuid, '2026-09-04'::date, $3::uuid",
      [thong.auth, thong.app, thong.app],
    );
    assert.equal(d04.snapshot.late_arrival_flag, false, "approved AM explanation exempts late penalty");
    assert.equal(Number(d04.snapshot.score_discipline), 10);

    // Labor KPI: 12 eligible workers -> Tier 1 (10-20 @ 150,000 FLAT_ALL = 1,800,000 VND)
    assert.equal(snap.labor_kpi_source, "ESTIMATED_ON_DAYS");
    assert.equal(snap.effective_eligible_workers, 12);
    assert.equal(snap.labor_commission_tier, 1);
    assert.equal(Number(snap.labor_commission_rate_vnd), 150000);
    assert.equal(Number(snap.labor_commission_bonus_vnd), 1800000);
    assert.equal(snap.next_tier_workers_needed, 9, "need 9 more workers to reach 21 (Tier 2)");
    assert.equal(Number(snap.next_tier_rate_vnd), 200000);

    // Seniority: joined 2025-01-10 -> > 1 full year by 2026-09-30 -> 1 * 250,000 = 250,000 VND
    assert.equal(snap.seniority_years, 1);
    assert.equal(Number(snap.seniority_allowance_vnd), 250000);
    assert.equal(snap.full_attendance_eligible, true);
    assert.equal(Number(snap.attendance_bonus_vnd), 400000);

    // Self-isolation check: Huy cannot read Thông's monthly dashboard
    await assert.rejects(
      rpc(
        "kpi_telesale_get_monthly_dashboard_v1",
        "$1::uuid, $2::uuid, '2026-09-01'::date, $3::uuid",
        [huy.auth, huy.app, thong.app],
      ),
      (err) => err?.code === "42501",
      "Telesale operator must not read peer monthly KPI dashboard",
    );
  });

  it("3. Switches to PARALLEL_PAYROLL (factory verified), applies serious violation forfeiture, and locks/approves immutably", async () => {
    // Advance policy to PARALLEL_PAYROLL (Step 2)
    const polRes = await rpc(
      "kpi_telesale_create_policy_version_v1",
      "$1::uuid, $2::uuid, $3::jsonb, 'Bật Bước 2 nối bảng công nhà máy'",
      [OWNER.auth, OWNER.app, JSON.stringify({ rollout_stage: "PARALLEL_PAYROLL" })],
    );
    assert.equal(polRes.policy.version, 2);
    assert.equal(polRes.policy.rollout_stage, "PARALLEL_PAYROLL");

    // Seed verified recruiter_payroll_kpi_snapshots for Sep 2026 with 25 eligible workers (Tier 2 @ 200k = 5,000,000)
    const periodId = nextUuid();
    await db.query(
      `insert into public.workday_recon_periods (
         period_id, period_code, label, default_start_date, default_end_date, status, created_by_app_user_id
       ) values ($1::uuid, '2026-09', 'Kỳ công Tháng 09/2026', '2026-09-01', '2026-09-30', 'OPEN', $2::uuid)`,
      [periodId, OWNER.app],
    );
    await db.query(
      `insert into public.recruiter_payroll_kpi_snapshots (
         period_id, project_id, recruiter_app_user_id,
         total_payroll_rows, eligible_worker_count, ineligible_worker_count, unmatched_row_count,
         total_workdays_sum, eligible_workdays_sum, total_hours_sum, is_stale, computed_by_app_user_id
       ) values ($1::uuid, $2, $3::uuid, 27, 25, 2, 0, 420, 405, 3360, false, $4::uuid)`,
      [periodId, projectId, thong.app, OWNER.app],
    );

    const p2 = await rpc(
      "kpi_telesale_recompute_period_v1",
      "$1::uuid, $2::uuid, '2026-09-01'::date, '2026-09-30'::date, $3::uuid",
      [OWNER.auth, OWNER.app, thong.app],
    );
    const s2 = p2.snapshots[0];
    assert.equal(s2.labor_kpi_source, "PAYROLL_VERIFIED");
    assert.equal(s2.effective_eligible_workers, 25);
    assert.equal(s2.labor_commission_tier, 2);
    assert.equal(Number(s2.labor_commission_bonus_vnd), 5000000);

    // Record serious violation forfeiture (Clause C) -> ALL bonuses become 0
    await rpc(
      "kpi_telesale_record_adjustment_v1",
      "$1::uuid, $2::uuid, $3::uuid, '2026-09-01'::date, null::date, 'BONUS_FORFEITED_VIOLATION', 0, 'CLAUSE_C_NDA_NONCOMPETE', 'Biên bản xử lý vi phạm bảo mật dữ liệu', 'BB-01'",
      [OWNER.auth, OWNER.app, thong.app],
    );
    const pForf = await rpc(
      "kpi_telesale_recompute_period_v1",
      "$1::uuid, $2::uuid, '2026-09-01'::date, '2026-09-30'::date, $3::uuid",
      [OWNER.auth, OWNER.app, thong.app],
    );
    assert.equal(pForf.snapshots[0].bonus_forfeited, true);
    assert.equal(Number(pForf.snapshots[0].total_bonus_vnd), 0);
    assert.equal(Number(pForf.snapshots[0].labor_commission_bonus_vnd), 0);
    assert.equal(Number(pForf.snapshots[0].work_kpi_monthly_bonus_vnd), 0);

    // Reverse forfeiture -> bonuses restored
    await rpc(
      "kpi_telesale_record_adjustment_v1",
      "$1::uuid, $2::uuid, $3::uuid, '2026-09-01'::date, null::date, 'BONUS_FORFEIT_REVERSAL', 0, null::text, 'Thu hồi quyết định kỷ luật sau xác minh lại', 'BB-02'",
      [OWNER.auth, OWNER.app, thong.app],
    );
    const pRestored = await rpc(
      "kpi_telesale_recompute_period_v1",
      "$1::uuid, $2::uuid, '2026-09-01'::date, '2026-09-30'::date, $3::uuid",
      [OWNER.auth, OWNER.app, thong.app],
    );
    assert.equal(pRestored.snapshots[0].bonus_forfeited, false);
    assert.equal(Number(pRestored.snapshots[0].labor_commission_bonus_vnd), 5000000);

    // Lock snapshot -> adjustments rejected with KPI_PERIOD_LOCKED, then Approve
    const locked = await rpc(
      "kpi_telesale_transition_month_status_v1",
      "$1::uuid, $2::uuid, $3::uuid, '2026-09-01'::date, 'LOCKED', null::uuid",
      [OWNER.auth, OWNER.app, thong.app],
    );
    assert.equal(locked.snapshot.status, "LOCKED");

    await assert.rejects(
      rpc(
        "kpi_telesale_record_adjustment_v1",
        "$1::uuid, $2::uuid, $3::uuid, '2026-09-01'::date, null::date, 'MANUAL_SCORE_DELTA', 2, null::text, 'Không được sửa sau khóa sổ', null::text",
        [OWNER.auth, OWNER.app, thong.app],
      ),
      (err) => err?.message?.includes("KPI_PERIOD_LOCKED"),
    );

    const approved = await rpc(
      "kpi_telesale_transition_month_status_v1",
      "$1::uuid, $2::uuid, $3::uuid, '2026-09-01'::date, 'APPROVED', null::uuid",
      [OWNER.auth, OWNER.app, thong.app],
    );
    assert.equal(approved.snapshot.status, "APPROVED");

    await assert.rejects(
      rpc(
        "kpi_telesale_transition_month_status_v1",
        "$1::uuid, $2::uuid, $3::uuid, '2026-09-01'::date, 'OPEN', null::uuid",
        [OWNER.auth, OWNER.app, thong.app],
      ),
      (err) => err?.message?.includes("KPI_SNAPSHOT_ALREADY_APPROVED"),
    );
  });

  it("4. Matches exact Excel Quarterly, 3-Month LCB progression (with step-down rule) & 13th-Month Salary formula (6M * 0.5 * 150% = 4.5M) + Cron", async () => {
    // Huy joined 2026-07-01 -> 6 months in 2026 -> N = 6/12 = 0.5000
    // Seed Q3 2026 monthly snapshots for Huy: 25 eligible workers/month, score = 92.00 (>= 85 -> Khá/Tốt)
    for (const m of ["2026-07-01", "2026-08-01", "2026-09-01"]) {
      await db.query(
        `insert into public.kpi_telesale_monthly_snapshots (
           app_user_id, period_month, policy_version, rollout_stage, status,
           final_work_kpi_score, work_kpi_grade, work_kpi_grade_label,
           effective_eligible_workers, estimated_eligible_workers
         ) values (
           $1::uuid, $2::date, 2, 'PARALLEL_PAYROLL', 'LOCKED',
           92.00, 'GOOD', 'Tốt', 25, 25
         )
         on conflict (app_user_id, period_month) do update
           set final_work_kpi_score = excluded.final_work_kpi_score,
               effective_eligible_workers = excluded.effective_eligible_workers`,
        [huy.app, m],
      );
    }

    const qaGood = await rpc(
      "kpi_telesale_get_quarterly_and_annual_v1",
      "$1::uuid, $2::uuid, 2026, 3, $3::uuid",
      [huy.auth, huy.app, huy.app],
    );
    const item = qaGood.items[0];
    assert.equal(Number(item.quarterly.avg_work_kpi_score), 92);
    assert.equal(Number(item.quarterly.quarterly_work_kpi_bonus_vnd), 1600000, "Q3 score 92 (Tốt) = 1.6M");
    assert.equal(item.quarterly.lcb_recommended_level, 2, "25 avg workers + KPI >= 85 -> LCB Level 2");
    assert.equal(Number(item.quarterly.lcb_recommended_salary_vnd), 7000000);
    assert.equal(item.quarterly.lcb_stepped_down_due_to_low_kpi, false);

    // Exact Excel row 79-80 proof: LCB 6,000,000 * N(6/12=0.5) * K(150%) = 4,500,000 VND!
    assert.equal(item.annual.months_worked_in_year, 6);
    assert.equal(Number(item.annual.n_factor), 0.5);
    assert.equal(item.annual.t13_effective_level, 2);
    assert.equal(Number(item.annual.t13_k_multiplier), 1.5);
    assert.equal(Number(item.annual.thirteenth_month_bonus_vnd), 4500000);
    assert.equal(Number(item.annual.annual_work_kpi_bonus_vnd), 3000000);

    // Now test Step-Down Rule: same 25 avg workers, but avg Work KPI = 82.00 (< 85)
    await db.query(
      "update public.kpi_telesale_monthly_snapshots set final_work_kpi_score = 82.00 where app_user_id = $1::uuid",
      [huy.app],
    );
    const qaLow = await rpc(
      "kpi_telesale_get_quarterly_and_annual_v1",
      "$1::uuid, $2::uuid, 2026, 3, $3::uuid",
      [huy.auth, huy.app, huy.app],
    );
    const itemLow = qaLow.items[0];
    assert.equal(itemLow.quarterly.lcb_recommended_level, 1, "KPI < 85 steps down LCB from Level 2 to Level 1");
    assert.equal(itemLow.quarterly.lcb_stepped_down_due_to_low_kpi, true);
    assert.equal(itemLow.annual.t13_effective_level, 1, "KPI < 85 steps down T13 from Level 2 (150%) to Level 1 (100%)");
    assert.equal(itemLow.annual.t13_stepped_down_due_to_low_kpi, true);
    assert.equal(Number(itemLow.annual.thirteenth_month_bonus_vnd), 3000000, "6M * 0.5 * 100% = 3,000,000 VND");

    // Verify daily cron recompute RPC runs cleanly for all active Telesale users
    const cronRes = await rpc(
      "kpi_telesale_recompute_cron_internal_v1",
      "'2026-10-15'::date",
      [],
    );
    assert.equal(cronRes.processed_telesale_count, 2, "must process both active Telesale operators (Thông & Huy)");
  });
});
