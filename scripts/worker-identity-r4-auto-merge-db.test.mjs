/**
 * UAT Hotfix Round 4 (R4) — Legacy Hold Batch Auto-Merge & Verified Account Link
 * Conflict Guard (Real PG18, LC_COLLATE='C').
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

const PRJ_A = "prj_wid_r4_a";
const PRJ_B = "prj_wid_r4_b";
const TEAM_A = "98940000-0000-4000-8000-000000000001";
const REC_A = "98940000-0000-4000-8000-000000000002";

const OWNER = {
  auth: "98940000-0000-4000-8000-000000000010",
  app: "98940000-0000-4000-8000-000000000011",
};
const OTHER_USER = {
  auth: "98940000-0000-4000-8000-000000000020",
  app: "98940000-0000-4000-8000-000000000021",
};

let seq = 1;
let codeSeq = 1;
let accSeq = 1;
function nextUuid() {
  return `98950000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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
async function connect(port, appName = "worker_identity_r4_test") {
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

describe("UAT Hotfix Round 4 — Auto-Merge Legacy Holds & Account Conflict Guard (PG18, LC_COLLATE=C)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;

  async function roleRpcOn(client, role, fn, args, casts) {
    const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
    await client.query("begin");
    try {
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

  async function seedProfile({
    status = "VERIFIED",
    displayName,
    cccd = null,
    nidKind = cccd ? "CCCD_12" : null,
    dob = null,
    gender = null,
    phone = null,
    address = null,
    issuedAt = null,
    issuedPlace = null,
    sourceFlow = "BACKFILL_APPLY",
  }) {
    const res = await setup.query(
      `select public.worker_identity_create_profile_guarded(
         $1, $2, $3, $4, $5::date, $6, $7, $8, $9::date, $10, null, $11::uuid, $12
       ) as res`,
      [status, displayName, cccd, nidKind, dob, gender, phone, address, issuedAt, issuedPlace, OWNER.app, sourceFlow],
    );
    return res.rows[0].res;
  }

  async function seedEntry({
    workerId = null,
    cccd = null,
    displayName,
    dob = "1995-05-05",
    gender = null,
    phone = "0912345678",
    address = "Bac Ninh, VN",
    issuedAt = null,
    issuedPlace = null,
    projectId = PRJ_A,
    firstWorkDate = "2026-10-01",
    createdAt = null,
    status = "ON",
    submitted = true,
  }) {
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(960000 + codeSeq++)}`;
    const details = {
      display_name: displayName,
      national_id: cccd === null ? { state: "unknown" } : { state: "provided", value: cccd },
      date_of_birth: dob === null ? { state: "unknown" } : { state: "provided", value: dob },
      address: address === null ? { state: "unknown" } : { state: "provided", value: address },
      phone: phone === null ? { state: "unknown" } : { state: "provided", value: phone },
      ...(gender !== null ? { gender: { state: "provided", value: gender } } : {}),
      ...(issuedAt !== null ? { national_id_issued_at: { state: "provided", value: issuedAt } } : {}),
      ...(issuedPlace !== null ? { national_id_issued_place: { state: "provided", value: issuedPlace } } : {}),
    };

    await setup.query("begin");
    try {
      await setup.query("insert into public.direct_entry_candidates(candidate_id) values ($1::uuid)", [candidateId]);
      await setup.query(
        "insert into public.direct_entry_submissions(submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [submissionId, OWNER.app],
      );
      await setup.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, labor_type, version, worker_id, created_at
         ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6::date, $7, $8::jsonb, $9::uuid, $10::uuid, 'hrp', 'TEMPORARY', 1, $11::uuid, coalesce($12::timestamptz, now()))`,
        [entryId, submissionId, candidateId, OWNER.app, projectId, firstWorkDate, empCode, JSON.stringify(details), REC_A, TEAM_A, workerId, createdAt],
      );
      if (submitted) {
        await setup.query("update public.direct_entry_submissions set state = 'SUBMITTED', version = 2 where submission_id = $1::uuid", [submissionId]);
      }
      if (status) {
        const { rows: [rRow] } = await setup.query(
          "insert into public.direct_entry_restricted_reasons(actor_user_id, reason_text) values ($1::uuid, 'Seed status') returning reason_id",
          [OWNER.app],
        );
        if (status === "OFF") {
          await setup.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, version, actor_user_id, reason_id
             ) values ($1::uuid, 'ON', $2::date, 1, $3::uuid, $4::uuid)`,
            [entryId, firstWorkDate, OWNER.app, rRow.reason_id],
          );
          await setup.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id
             ) values ($1::uuid, 'OFF', $2::date, $2::date, 'Seed off', 2, $3::uuid, $4::uuid)`,
            [entryId, firstWorkDate, OWNER.app, rRow.reason_id],
          );
        } else {
          await setup.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, version, actor_user_id, reason_id
             ) values ($1::uuid, $2, $3::date, 1, $4::uuid, $5::uuid)`,
            [entryId, status, firstWorkDate, OWNER.app, rRow.reason_id],
          );
        }
      }
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    return { entryId, submissionId, candidateId, empCode };
  }

  async function seedLegacyHold({
    holdReason = "LEGACY_IDENTITY_CONFLICT",
    cccd = null,
    workerId = null,
    targetEntryId = null,
    sourceEntryIds = [],
    allowAlongsideProfile = false,
  }) {
    if (allowAlongsideProfile) {
      await setup.query("begin");
      try {
        await setup.query("select pg_catalog.set_config('app.worker_identity_resolving_hold', 'true', true)");
        const { rows: [row] } = await setup.query(
          `insert into public.worker_identity_review_holds (
             hold_status, hold_reason, national_id_normalized, worker_id, target_entry_id, source_entry_ids
           ) values ('OPEN', $1, $2, $3::uuid, $4::uuid, $5::uuid[])
           returning hold_id`,
          [holdReason, cccd, workerId, targetEntryId ?? sourceEntryIds[0] ?? null, sourceEntryIds],
        );
        await setup.query("commit");
        return row.hold_id;
      } catch (err) {
        await setup.query("rollback").catch(() => {});
        throw err;
      }
    }
    const { rows: [row] } = await setup.query(
      `insert into public.worker_identity_review_holds (
         hold_status, hold_reason, national_id_normalized, worker_id, target_entry_id, source_entry_ids
       ) values ('OPEN', $1, $2, $3::uuid, $4::uuid, $5::uuid[])
       returning hold_id`,
      [holdReason, cccd, workerId, targetEntryId ?? sourceEntryIds[0] ?? null, sourceEntryIds],
    );
    return row.hold_id;
  }

  async function seedWorkerAccount({
    cccd,
    displayName = "Worker Acc",
    accountState = "ACTIVE",
    workerId = null,
    verifiedEntryIds = [],
    mappingReviewReason = null,
    candidateWorkerIds = [],
  }) {
    const loginCode = `nld_${String(accSeq++).padStart(32, "0")}`;
    const authId = nextUuid();
    await setup.query("insert into auth.users(id, email) values ($1::uuid, $2)", [authId, `${loginCode}@hrpartner.vn`]);
    const { rows: [uRow] } = await setup.query(
      `insert into public.direct_entry_app_users(auth_subject, display_name, enabled, authz_managed)
       values ($1::uuid, $2, true, true) returning app_user_id`,
      [authId, displayName],
    );
    const { rows: [waRow] } = await setup.query(
      `insert into public.worker_accounts (
         worker_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id,
         display_name, account_state, activated_at,
         locked_at, lock_reason
       ) values (
         $1::uuid, $2, right($2, 4), $3, $4::uuid, $5, $6, now(),
         case when $6 = 'LOCKED' then now() else null end,
         case when $6 = 'LOCKED' then 'Test lock' else null end
       ) returning worker_account_id`,
      [workerId, cccd, loginCode, uRow.app_user_id, displayName, accountState],
    );
    for (const eid of verifiedEntryIds) {
      await setup.query(
        `insert into public.worker_account_entry_links (
           worker_account_id, entry_id, link_state, verified_cccd_snapshot,
           verified_entry_version, verified_at, verified_by_app_user_id
         ) values ($1::uuid, $2::uuid, 'VERIFIED', $3, 1, now(), $4::uuid)`,
        [waRow.worker_account_id, eid, cccd, OWNER.app],
      );
    }
    if (mappingReviewReason) {
      await setup.query(
        `insert into public.worker_account_mapping_reviews (
           worker_account_id, review_status, review_reason, candidate_worker_ids, evidence
         ) values ($1::uuid, 'OPEN', $2, $3::uuid[], '{}'::jsonb)`,
        [waRow.worker_account_id, mappingReviewReason, candidateWorkerIds],
      );
    }
    return { workerAccountId: waRow.worker_account_id, appUserId: uRow.app_user_id, loginCode };
  }

  async function clearOpenReviewHolds() {
    await setup.query(
      `update public.worker_identity_review_holds
          set hold_status = 'RESOLVED',
              resolved_by_user_id = $1::uuid,
              resolved_at = now(),
              resolution_note = '[TEST_RESET]'
        where hold_status = 'OPEN'`,
      [OWNER.app],
    );
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    if (!initdb || !pgCtl) {
      throw new Error("PG18 binaries not found");
    }
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "worker-id-r4-db-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "pg.log");

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"], { ignoreOutput: true });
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

    setup = await connect(port, "r4_setup");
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
      loadConfig: async () => ({ databaseUrl, projectRef: "r4db", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });

    await setup.query("begin");
    try {
      const { rows: depts } = await setup.query(
        "select department_id::text, system_key from public.organization_departments where is_active = true",
      );
      const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
      const { rows: grps } = await setup.query(
        "select group_id::text, code from public.authz_user_groups where active = true",
      );
      const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

      await setup.query("insert into auth.users(id, email) values ($1::uuid, 'owner@r4.local'), ($2::uuid, 'other@r4.local')", [OWNER.auth, OTHER_USER.auth]);
      await setup.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, 'R4 Owner', true, true, 1), ($3::uuid, $4::uuid, 'R4 Other', true, true, 1)`,
        [OWNER.app, OWNER.auth, OTHER_USER.app, OTHER_USER.auth],
      );
      const ownerPersonId = nextUuid();
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, 'EMP-R4-OWNER', 'R4 Owner', '2025-01-01', 'ACTIVE', 1)`,
        [ownerPersonId],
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
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed R4 Owner', true, 'PROTECTED_OWNER_ADMIN')`,
        [grpByCode.SYSTEM_ADMIN, OWNER.app],
      );
      await setup.query(
        `insert into public.teams (team_id, code, display_name)
         values ($1::uuid, 'TEAM_R4_A', 'Team R4 A')`,
        [TEAM_A],
      );
      await setup.query(
        `insert into public.recruiters (recruiter_id, display_name)
         values ($1::uuid, 'Rec R4')`,
        [REC_A],
      );
      await setup.query(
        `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from)
         values ($1::uuid, 'hrp', '2024-01-01')`,
        [REC_A],
      );
      await setup.query(
        `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from)
         values ($1::uuid, $2::uuid, '2024-01-01')`,
        [REC_A, TEAM_A],
      );
      await setup.query(
        `insert into public.direct_entry_projects (project_id, display_name, active, version)
         values ($1, 'Dự án R4 A', true, 1), ($2, 'Dự án R4 B', true, 1)`,
        [PRJ_A, PRJ_B],
      );
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
  });

  after(async () => {
    for (const c of clients) await c.end().catch(() => {});
    if (started && pgCtl) runBin(pgCtl, ["-D", pgData, "-m", "immediate", "-w", "stop"], { ignoreOutput: true });
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  });

  it("1. Auto-merges multi-episode same-CCCD cluster (mixed ON/OFF, blank/invalid fields, different DOB formats, ON->OFF after info edit), preserves history & is idempotent", async () => {
    await clearOpenReviewHolds();
    const cccd = "009096000001";

    // Episode 1 (oldest): OFF, valid dd/mm/yyyy DOB, valid gender & issued_place, later gets personal-info edit then ON->OFF edit
    const ep1 = await seedEntry({
      cccd,
      displayName: "Nguyễn Thị Hồng",
      dob: "15/08/1992",
      gender: "FEMALE",
      phone: "0911111111",
      address: "Hà Nội cũ",
      issuedAt: "01/02/2020",
      issuedPlace: "Cục CSQLHC",
      projectId: PRJ_A,
      firstWorkDate: "2026-08-01",
      createdAt: "2026-08-01T10:00:00Z",
      status: "OFF",
    });

    // Episode 2 (middle): ON, missing DOB (null), blank/placeholder optional fields, different casing on same name
    const ep2 = await seedEntry({
      cccd,
      displayName: "NGUYỄN THỊ HỒNG",
      dob: null,
      gender: null, // omitted -> fallback to ep1
      phone: "abc", // invalid < 8 digits -> discarded
      address: "--", // placeholder -> discarded
      issuedAt: "31/02/2021", // invalid calendar date -> discarded
      issuedPlace: "N/A", // placeholder -> discarded
      projectId: PRJ_B,
      firstWorkDate: "2026-09-10",
      createdAt: "2026-09-10T10:00:00Z",
      status: "ON",
    });

    // Episode 3 (newest): ON, ISO DOB matching 15/08/1992, valid newer phone & issuedAt
    const ep3 = await seedEntry({
      cccd,
      displayName: "  nguyễn   thị hồng ",
      dob: "1992-08-15",
      gender: null,
      phone: "0988777666",
      address: null,
      issuedAt: "2022-05-06",
      issuedPlace: null,
      projectId: PRJ_A,
      firstWorkDate: "2026-10-01",
      createdAt: "2026-10-01T10:00:00Z",
      status: "ON",
    });

    // Personal-info edit on ep1 at 2026-10-15 updating address to 'Bắc Ninh mới'
    const { rows: [rsnInfo] } = await setup.query(
      "insert into public.direct_entry_restricted_reasons(actor_user_id, reason_text) values ($1::uuid, 'Edit address') returning reason_id",
      [OWNER.app],
    );
    const { rows: [{ worker_details: wd1Before }] } = await setup.query(
      "select worker_details from public.direct_entries where entry_id = $1::uuid",
      [ep1.entryId],
    );
    const { rows: [{ worker_details: wd1After }] } = await setup.query(
      `update public.direct_entries
          set worker_details = jsonb_set(worker_details, '{address}', '{"state":"provided","value":"Bắc Ninh mới"}'::jsonb),
              version = 2
        where entry_id = $1::uuid
        returning worker_details`,
      [ep1.entryId],
    );
    const { rows: [revInfo] } = await setup.query(
      `insert into public.direct_entry_revisions (
         entry_id, version, actor_user_id, reason_id, before_snapshot, after_snapshot, created_at
       ) values ($1::uuid, 2, $2::uuid, $3::uuid, $4::jsonb, $5::jsonb, '2026-10-15T00:00:00Z')
       returning revision_id`,
      [ep1.entryId, OWNER.app, rsnInfo.reason_id, JSON.stringify({ worker_details: wd1Before }), JSON.stringify({ worker_details: wd1After })],
    );
    await setup.query(
      `insert into public.direct_entry_worker_revision_snapshots (
         revision_id, entry_id, version, before_snapshot, after_snapshot, created_at
       ) values ($1::uuid, $2::uuid, 2, $3::jsonb, $4::jsonb, '2026-10-15T00:00:00Z')`,
      [revInfo.revision_id, ep1.entryId, JSON.stringify({ worker_details: wd1Before }), JSON.stringify({ worker_details: wd1After })],
    );

    // Unrelated ON->OFF status edit on ep1 at 2026-11-01 AFTER the personal-info edit (must NOT bump phone timestamp!)
    const { rows: [rsnOff] } = await setup.query(
      "insert into public.direct_entry_restricted_reasons(actor_user_id, reason_text) values ($1::uuid, 'Status OFF') returning reason_id",
      [OWNER.app],
    );
    const { rows: [revOff] } = await setup.query(
      `insert into public.direct_entry_revisions (
         entry_id, version, actor_user_id, reason_id, before_snapshot, after_snapshot, created_at
       ) values ($1::uuid, 3, $2::uuid, $3::uuid, $4::jsonb, $4::jsonb, '2026-11-01T00:00:00Z')
       returning revision_id`,
      [ep1.entryId, OWNER.app, rsnOff.reason_id, JSON.stringify({ worker_details: wd1After })],
    );
    await setup.query(
      `insert into public.direct_entry_worker_revision_snapshots (
         revision_id, entry_id, version, before_snapshot, after_snapshot, created_at
       ) values ($1::uuid, $2::uuid, 3, $3::jsonb, $3::jsonb, '2026-11-01T00:00:00Z')`,
      [revOff.revision_id, ep1.entryId, JSON.stringify({ worker_details: wd1After })],
    );

    const holdId = await seedLegacyHold({
      holdReason: "LEGACY_MISSING_DOB",
      cccd,
      sourceEntryIds: [ep1.entryId, ep2.entryId, ep3.entryId],
    });

    // Dry run preview
    const preview = await serviceRpc(
      "worker_identity_auto_merge_legacy_holds",
      [OWNER.app, true, "Preview R4"],
      ["uuid", "boolean", "text"],
    );
    assert.equal(preview.ok, true);
    assert.equal(preview.dry_run, true);
    assert.equal(preview.total_open_legacy_holds, 1);
    assert.equal(preview.eligible_count, 1);
    assert.equal(preview.needs_manual_count, 0);
    assert.equal(preview.merged_count, 0);
    assert.equal(preview.eligible_items.length, 1);
    assert.equal(preview.eligible_items[0].hold_id, holdId);
    assert.equal(preview.eligible_items[0].profile_mode, "CREATE_NEW");
    assert.equal(JSON.stringify(preview).match(/\b009096\d{6}\b/), null, "Preview must mask CCCD");

    // Execute
    const execRes = await serviceRpc(
      "worker_identity_auto_merge_legacy_holds",
      [OWNER.app, false, "Execute R4"],
      ["uuid", "boolean", "text"],
    );
    assert.equal(execRes.ok, true);
    assert.equal(execRes.dry_run, false);
    assert.equal(execRes.total_open_legacy_holds, 1);
    assert.equal(execRes.eligible_count, 1);
    assert.equal(execRes.merged_count, 1);
    assert.equal(execRes.created_profiles_count, 1);
    assert.equal(execRes.reused_profiles_count, 0);
    assert.equal(execRes.attached_entries_count, 3);
    assert.equal(execRes.remaining_open_holds_count, 0);
    assert.deepEqual(execRes.remaining_by_reason, {});
    assert.equal(JSON.stringify(execRes).match(/\b009096\d{6}\b/), null, "Execute result must mask CCCD");

    // Verify canonical worker profile per-field selection & provenance
    const { rows: profiles } = await setup.query(
      `select worker_id, worker_code, identity_status, gender, phone, address,
              national_id_issued_place,
              to_char(date_of_birth, 'YYYY-MM-DD') as dob_str,
              to_char(national_id_issued_at, 'YYYY-MM-DD') as issued_at_str
         from public.worker_profiles
        where national_id_normalized = $1 and merged_into_worker_id is null`,
      [cccd],
    );
    assert.equal(profiles.length, 1);
    const wp = profiles[0];
    assert.equal(wp.identity_status, "VERIFIED");
    assert.equal(wp.dob_str, "1992-08-15");
    assert.equal(wp.gender, "FEMALE");
    assert.equal(wp.phone, "0988777666"); // ep3 newer phone beat ep1 despite 2026-11-01 ON->OFF status edit!
    assert.equal(wp.address, "Bắc Ninh mới"); // ep1 address edit at 2026-10-15 preserved
    assert.equal(wp.issued_at_str, "2022-05-06"); // ep3 valid date beat ep2 invalid 31/02/2021
    assert.equal(wp.national_id_issued_place, "Cục CSQLHC"); // ep1 valid place beat ep2 placeholder N/A

    const { rows: [wpRev] } = await setup.query(
      `select source_flow, field_provenance from public.worker_profile_revisions where worker_id = $1::uuid order by version asc limit 1`,
      [wp.worker_id],
    );
    assert.equal(wpRev.source_flow, "RECONCILE_MERGE");
    assert.equal(wpRev.field_provenance.phone.source_kind, "EPISODE_SELECTION");
    assert.equal(wpRev.field_provenance.phone.source_entry_id, ep3.entryId);
    assert.equal(wpRev.field_provenance.address.source_kind, "EPISODE_SELECTION");
    assert.equal(wpRev.field_provenance.address.source_entry_id, ep1.entryId);

    // Full history preserved on direct_entries & audit events
    const { rows: entryRevs } = await setup.query(
      `select count(*)::integer as cnt from public.direct_entry_revisions where entry_id = $1::uuid`,
      [ep1.entryId],
    );
    assert.ok(entryRevs[0].cnt >= 2);
    const { rows: batchAudit } = await setup.query(
      `select action, outcome from public.direct_entry_audit_events where action = 'worker_identity_auto_merge_legacy_holds'`,
    );
    assert.equal(batchAudit.length, 1);
    assert.equal(batchAudit[0].outcome, "APPLIED");

    // Idempotent rerun -> 0 errors, still 1 profile
    const rerun = await serviceRpc(
      "worker_identity_auto_merge_legacy_holds",
      [OWNER.app, false, "Rerun R4"],
      ["uuid", "boolean", "text"],
    );
    assert.equal(rerun.ok, true);
    assert.equal(rerun.total_open_legacy_holds, 0);
    assert.equal(rerun.merged_count, 0);
    assert.equal(rerun.skipped_count, 0);
    const { rows: profilesAfter } = await setup.query(
      `select count(*)::integer as cnt from public.worker_profiles where national_id_normalized = $1 and merged_into_worker_id is null`,
      [cccd],
    );
    assert.equal(profilesAfter[0].cnt, 1);
  });

  it("2. Scans beyond page 1 (>50 holds) & USE_EXISTING preserves INTAKE_UPDATE/PRIVILEGED_EDIT fields and selects the newest valid value for other fields with accurate provenance", async () => {
    await clearOpenReviewHolds();

    // Case A: USE_EXISTING profile where `address` was cleared by INTAKE_UPDATE, `phone` was never edited (empty),
    // The newer episode supplies a corrected gender while the direct clear stays protected.
    const cccdUse = "009096000010";
    const wpExisting = await seedProfile({
      status: "LEGACY_UNVERIFIED",
      displayName: "Trần Văn Bình",
      cccd: cccdUse,
      dob: "1990-03-15",
      gender: "MALE",
      phone: null,
      address: null,
      issuedAt: null,
      issuedPlace: null,
      sourceFlow: "BACKFILL_APPLY",
    });
    const epExisting = await seedEntry({
      workerId: wpExisting.worker_id,
      cccd: cccdUse,
      displayName: "Trần Văn Bình",
      dob: "1990-03-15",
      gender: "MALE",
      phone: "0912000001",
      address: "Should Stay Cleared",
      issuedAt: "2021-01-10",
      issuedPlace: "CA Hà Nội",
      projectId: PRJ_A,
      createdAt: "2026-09-01T10:00:00Z",
    });
    const epNew = await seedEntry({
      workerId: null,
      cccd: cccdUse,
      displayName: "TRẦN VĂN BÌNH",
      dob: null,
      gender: "FEMALE", // newer valid value replaces the unprotected profile value
      phone: "0912000002", // newer valid phone -> fills empty unprotected wpExisting.phone
      address: "Should Not Overwrite Direct Clear",
      issuedAt: null,
      issuedPlace: null,
      projectId: PRJ_B,
      createdAt: "2026-10-05T10:00:00Z",
    });
    // Record INTAKE_UPDATE clearing `address` and PRIVILEGED_EDIT clearing `national_id_issued_place`
    await setup.query(
      `insert into public.worker_profile_revisions (
         worker_id, version, source_flow, actor_user_id, changed_fields, before_snapshot, after_snapshot
       ) values
       ($1::uuid, 2, 'INTAKE_UPDATE', $2::uuid, array['address'], '{"address":"Old Addr"}'::jsonb, '{"address":null}'::jsonb),
       ($1::uuid, 3, 'PRIVILEGED_EDIT', $2::uuid, array['national_id_issued_place'], '{"national_id_issued_place":"Old Place"}'::jsonb, '{"national_id_issued_place":null}'::jsonb)`,
      [wpExisting.worker_id, OWNER.app],
    );
    await setup.query("update public.worker_profiles set version = 3 where worker_id = $1::uuid", [wpExisting.worker_id]);

    const holdUse = await seedLegacyHold({
      holdReason: "LEGACY_IDENTITY_CONFLICT",
      cccd: cccdUse,
      workerId: wpExisting.worker_id,
      sourceEntryIds: [epNew.entryId],
      allowAlongsideProfile: true,
    });

    // Seed 52 additional eligible legacy holds so total OPEN legacy holds = 53 (> 50 page-1 limit)
    for (let i = 1; i <= 52; i += 1) {
      const batchCccd = `00909610${String(i).padStart(4, "0")}`;
      const epBatch = await seedEntry({
        cccd: batchCccd,
        displayName: `Lao Động Hàng Loạt ${i}`,
        dob: "1994-04-04",
      });
      await seedLegacyHold({
        holdReason: "LEGACY_IDENTITY_CONFLICT",
        cccd: batchCccd,
        sourceEntryIds: [epBatch.entryId],
      });
    }

    const res = await serviceRpc(
      "worker_identity_auto_merge_legacy_holds",
      [OWNER.app, false, "Full queue merge"],
      ["uuid", "boolean", "text"],
    );
    assert.equal(res.total_open_legacy_holds, 53);
    assert.equal(res.merged_count, 53);
    assert.equal(res.created_profiles_count, 52);
    assert.equal(res.reused_profiles_count, 1);
    assert.equal(res.remaining_open_holds_count, 0);

    const { rows: [wpAfter] } = await setup.query(
      `select identity_status, gender, phone, address, national_id_issued_place,
              to_char(national_id_issued_at, 'YYYY-MM-DD') as issued_at_str
         from public.worker_profiles where worker_id = $1::uuid`,
      [wpExisting.worker_id],
    );
    assert.equal(wpAfter.identity_status, "VERIFIED");
    assert.equal(wpAfter.gender, "FEMALE", "Latest valid gender replaces the existing value");
    assert.equal(wpAfter.phone, "0912000002", "Empty unprotected phone filled from newer unlinked episode");
    assert.equal(wpAfter.issued_at_str, "2021-01-10", "Empty unprotected issued_at filled from existing episode");
    assert.equal(wpAfter.address, null, "INTAKE_UPDATE cleared address must stay null");
    assert.equal(wpAfter.national_id_issued_place, null, "PRIVILEGED_EDIT cleared issued_place must stay null");

    const { rows: [revMerge] } = await setup.query(
      `select source_flow, field_provenance from public.worker_profile_revisions
        where worker_id = $1::uuid and source_flow = 'RECONCILE_MERGE' order by version desc limit 1`,
      [wpExisting.worker_id],
    );
    assert.equal(revMerge.field_provenance.phone.source_kind, "EPISODE_SELECTION");
    assert.equal(revMerge.field_provenance.phone.source_entry_id, epNew.entryId);
    assert.equal(revMerge.field_provenance.national_id_issued_at.source_kind, "EPISODE_SELECTION");
    assert.equal(revMerge.field_provenance.national_id_issued_at.source_entry_id, epExisting.entryId);
    assert.equal(revMerge.field_provenance.gender.source_kind, "EPISODE_SELECTION");
    assert.equal(revMerge.field_provenance.gender.source_entry_id, epNew.entryId);
    assert.equal(revMerge.field_provenance.address.source_kind, "EMPTY");

    // Also check manual reconcile USE_EXISTING captures EPISODE_SELECTION for existing linked episode
    const cccdManualUse = "009096000011";
    const wpMan = await seedProfile({
      displayName: "Phạm Văn Cường",
      cccd: cccdManualUse,
      dob: "1991-07-07",
      phone: null,
    });
    const epManExisting = await seedEntry({
      workerId: wpMan.worker_id,
      cccd: cccdManualUse,
      displayName: "Phạm Văn Cường",
      dob: "1991-07-07",
      phone: "0977000111",
      projectId: PRJ_A,
    });
    const epManNew = await seedEntry({
      workerId: null,
      cccd: cccdManualUse,
      displayName: "Phạm Văn Cường",
      dob: "1991-07-07",
      phone: null,
      projectId: PRJ_B,
    });
    const holdMan = await seedLegacyHold({
      holdReason: "LEGACY_IDENTITY_CONFLICT",
      cccd: cccdManualUse,
      workerId: wpMan.worker_id,
      sourceEntryIds: [epManNew.entryId],
      allowAlongsideProfile: true,
    });
    const manRes = await serviceRpc(
      "worker_identity_reconcile_legacy_hold",
      [OWNER.app, holdMan, [epManNew.entryId], "USE_EXISTING", wpMan.worker_id, null, null, null, "0977000111", null, null, null, "Manual existing"],
      ["uuid", "uuid", "uuid[]", "text", "uuid", "text", "date", "text", "text", "text", "date", "text", "text"],
    );
    assert.equal(manRes.field_provenance.phone.source_kind, "EPISODE_SELECTION");
    assert.equal(manRes.field_provenance.phone.source_entry_id, epManExisting.entryId);
    assert.ok(holdUse);
  });

  it("3. Merges different names and birth dates by CCCD, leaves missing DOB null and preserves transfer holds", async () => {
    await clearOpenReviewHolds();

    // A newer name wins even when the newer episode has no DOB.
    const cccdName = "009096000021";
    const eName1 = await seedEntry({
      cccd: cccdName, displayName: "Nguyễn Văn X", dob: "1990-01-01", projectId: PRJ_A,
      createdAt: "2026-09-01T10:00:00Z",
    });
    const eName2 = await seedEntry({
      cccd: cccdName, displayName: "Trần Thị Y", dob: null, projectId: PRJ_B,
      createdAt: "2026-10-01T10:00:00Z",
    });
    const hName = await seedLegacyHold({ holdReason: "LEGACY_IDENTITY_CONFLICT", cccd: cccdName, sourceEntryIds: [eName1.entryId, eName2.entryId] });

    // The last valid supplied DOB wins, including a year-first slash date.
    const cccdDob = "009096000022";
    const eDob1 = await seedEntry({
      cccd: cccdDob, displayName: "Lê Văn Z", dob: "01/01/1990", projectId: PRJ_A,
      createdAt: "2026-09-01T10:00:00Z",
    });
    const eDob2 = await seedEntry({
      cccd: cccdDob, displayName: "Lê Văn Z", dob: "1991/02/02", projectId: PRJ_B,
      createdAt: "2026-10-01T10:00:00Z",
    });
    const hDob = await seedLegacyHold({ holdReason: "LEGACY_IDENTITY_CONFLICT", cccd: cccdDob, sourceEntryIds: [eDob1.entryId, eDob2.entryId] });

    // No source supplies a birth date.
    const cccdNoDob = "009096000023";
    const eNoDob = await seedEntry({ cccd: cccdNoDob, displayName: "Hoàng Văn K", dob: null, projectId: PRJ_A });
    const hNoDob = await seedLegacyHold({ holdReason: "LEGACY_MISSING_DOB", cccd: cccdNoDob, sourceEntryIds: [eNoDob.entryId] });

    // Transfer hold (AMBIGUOUS_MULTI_SOURCE_TRANSFER) must NEVER be touched
    const cccdTr = "009096000024";
    const wpTr = await seedProfile({ displayName: "Transfer Worker", cccd: cccdTr, dob: "1993-03-03" });
    const eTrTarget = await seedEntry({ workerId: wpTr.worker_id, cccd: cccdTr, displayName: "Transfer Worker", dob: "1993-03-03", projectId: PRJ_A });
    const eTrSrc = await seedEntry({ workerId: wpTr.worker_id, cccd: cccdTr, displayName: "Transfer Worker", dob: "1993-03-03", projectId: PRJ_B });
    const hTransfer = await seedLegacyHold({
      holdReason: "AMBIGUOUS_MULTI_SOURCE_TRANSFER",
      cccd: cccdTr,
      workerId: wpTr.worker_id,
      targetEntryId: eTrTarget.entryId,
      sourceEntryIds: [eTrSrc.entryId],
    });

    const preview = await serviceRpc("worker_identity_auto_merge_legacy_holds", [OWNER.app, true, null], ["uuid", "boolean", "text"]);
    assert.equal(preview.total_open_legacy_holds, 3);
    assert.equal(preview.transfer_holds_untouched_count, 1);
    assert.equal(preview.eligible_count, 3);
    assert.equal(preview.needs_manual_count, 0);
    assert.equal(preview.skipped_count, 0);

    const execRes = await serviceRpc("worker_identity_auto_merge_legacy_holds", [OWNER.app, false, null], ["uuid", "boolean", "text"]);
    assert.equal(execRes.merged_count, 3);
    assert.equal(execRes.attached_entries_count, 5);
    assert.equal(execRes.needs_manual_count, 0);
    assert.equal(execRes.transfer_holds_untouched_count, 1);
    assert.equal(execRes.remaining_open_holds_count, 1);
    assert.deepEqual(execRes.remaining_by_reason, { AMBIGUOUS_MULTI_SOURCE_TRANSFER: 1 });

    const { rows } = await setup.query(
      `select h.hold_id, h.hold_status, p.display_name, to_char(p.date_of_birth, 'YYYY-MM-DD') as dob
         from public.worker_identity_review_holds h
         left join public.worker_profiles p on p.worker_id=h.resolved_worker_id
        where h.hold_id=any($1::uuid[])`,
      [[hName, hDob, hNoDob, hTransfer]],
    );
    const byHold = new Map(rows.map(row => [row.hold_id, row]));
    assert.equal(byHold.get(hName).display_name, "Trần Thị Y");
    assert.equal(byHold.get(hName).dob, "1990-01-01", "A newer blank DOB does not erase a valid DOB");
    assert.equal(byHold.get(hDob).dob, "1991-02-02");
    assert.equal(byHold.get(hNoDob).dob, null);
    assert.equal(byHold.get(hTransfer).hold_status, "OPEN");

  });

  it("4. Enforces verified account link conflict guard in manual reconcile, auto-link, and batch auto-merge while valid clusters in same batch still merge", async () => {
    await clearOpenReviewHolds();

    // Conflict A: ACCOUNT_OWNED_BY_OTHER_PROFILE
    const wpOther = await seedProfile({ displayName: "Other Profile", cccd: "009096000090", dob: "1990-01-01" });
    const cccdConfOwn = "009096000031";
    const epConfOwn = await seedEntry({ cccd: cccdConfOwn, displayName: "Conf Owned", dob: "1992-01-01" });
    const holdConfOwn = await seedLegacyHold({ holdReason: "LEGACY_IDENTITY_CONFLICT", cccd: cccdConfOwn, sourceEntryIds: [epConfOwn.entryId] });
    await seedWorkerAccount({ cccd: cccdConfOwn, displayName: "Conf Owned Acc", workerId: wpOther.worker_id });

    // Manual reconcile must raise PT409 REVIEW_HOLD_ACCOUNT_CONFLICT with 0 mutations
    let manualErr = null;
    try {
      await serviceRpc(
        "worker_identity_reconcile_legacy_hold",
        [OWNER.app, holdConfOwn, [epConfOwn.entryId], "CREATE_NEW", null, "Conf Owned", "1992-01-01", null, null, null, null, null, "Manual try"],
        ["uuid", "uuid", "uuid[]", "text", "uuid", "text", "date", "text", "text", "text", "date", "text", "text"],
      );
    } catch (err) {
      manualErr = err;
    }
    assert.ok(manualErr);
    assert.equal(manualErr.code, "PT409");
    assert.match(manualErr.message, /REVIEW_HOLD_ACCOUNT_CONFLICT/);
    const detailObj = JSON.parse(manualErr.detail);
    assert.equal(detailObj.has_conflict, true);
    assert.equal(detailObj.reason, "ACCOUNT_OWNED_BY_OTHER_PROFILE");
    assert.deepEqual(detailObj.conflicting_worker_ids, [wpOther.worker_id]);

    // Hold stayed OPEN and entry stayed unlinked
    const { rows: [epAfterErr] } = await setup.query("select worker_id from public.direct_entries where entry_id = $1::uuid", [epConfOwn.entryId]);
    assert.equal(epAfterErr.worker_id, null);

    // Conflict B: ACCOUNT_HAS_OTHER_PROFILE_VERIFIED_LINK
    const cccdConfLink = "009096000032";
    const wpOtherLink = await seedProfile({ displayName: "Other Link Owner", cccd: "009096000091", dob: "1991-01-01" });
    const epOtherLinked = await seedEntry({ workerId: wpOtherLink.worker_id, cccd: "009096000091", displayName: "Other Link Owner" });
    const epConfLink = await seedEntry({ cccd: cccdConfLink, displayName: "Conf Link", dob: "1993-02-02" });
    const holdConfLink = await seedLegacyHold({ holdReason: "LEGACY_IDENTITY_CONFLICT", cccd: cccdConfLink, sourceEntryIds: [epConfLink.entryId] });
    await seedWorkerAccount({ cccd: cccdConfLink, displayName: "Conf Link Acc", workerId: null, verifiedEntryIds: [epOtherLinked.entryId] });

    // Conflict C: ACCOUNT_MAPPING_REVIEW_CONFLICT
    const cccdConfRev = "009096000033";
    const epConfRev = await seedEntry({ cccd: cccdConfRev, displayName: "Conf Review", dob: "1993-03-03" });
    const holdConfRev = await seedLegacyHold({ holdReason: "LEGACY_IDENTITY_CONFLICT", cccd: cccdConfRev, sourceEntryIds: [epConfRev.entryId] });
    await seedWorkerAccount({
      cccd: cccdConfRev,
      displayName: "Conf Rev Acc",
      workerId: null,
      mappingReviewReason: "CONFLICTING_PROFILES",
      candidateWorkerIds: [wpOther.worker_id],
    });

    // Valid cluster D in the SAME batch (with clean unlinked legacy account -> auto-binds & creates verified link)
    const cccdValid = "009096000034";
    const epValid = await seedEntry({ cccd: cccdValid, displayName: "Valid Clean Cluster", dob: "1994-04-04" });
    const holdValid = await seedLegacyHold({ holdReason: "LEGACY_IDENTITY_CONFLICT", cccd: cccdValid, sourceEntryIds: [epValid.entryId] });
    const cleanAcc = await seedWorkerAccount({
      cccd: cccdValid,
      displayName: "Valid Clean Acc",
      workerId: null,
      mappingReviewReason: "IDENTITY_REVIEW_HOLD_OPEN",
    });

    // Preview detects 3 ACCOUNT_LINK_CONFLICT and 1 eligible
    const preview = await serviceRpc("worker_identity_auto_merge_legacy_holds", [OWNER.app, true, null], ["uuid", "boolean", "text"]);
    assert.equal(preview.eligible_count, 1);
    assert.equal(preview.needs_manual_count, 3);
    const prevSkip = new Map(preview.skipped_items.map((s) => [s.hold_id, s]));
    assert.equal(prevSkip.get(holdConfOwn).reason, "ACCOUNT_LINK_CONFLICT");
    assert.equal(prevSkip.get(holdConfOwn).acct_reason, "ACCOUNT_OWNED_BY_OTHER_PROFILE");
    assert.equal(prevSkip.get(holdConfLink).reason, "ACCOUNT_LINK_CONFLICT");
    assert.equal(prevSkip.get(holdConfLink).acct_reason, "ACCOUNT_HAS_OTHER_PROFILE_VERIFIED_LINK");
    assert.equal(prevSkip.get(holdConfRev).reason, "ACCOUNT_LINK_CONFLICT");
    assert.equal(prevSkip.get(holdConfRev).acct_reason, "ACCOUNT_MAPPING_REVIEW_CONFLICT");

    // Execute merges valid cluster D cleanly without rolling back despite conflicted clusters in same batch
    const execRes = await serviceRpc("worker_identity_auto_merge_legacy_holds", [OWNER.app, false, "Batch with conflicts"], ["uuid", "boolean", "text"]);
    assert.equal(execRes.merged_count, 1);
    assert.equal(execRes.merged_items[0].hold_id, holdValid);
    assert.equal(execRes.account_links_created_count, 1);
    assert.equal(execRes.skipped_count, 3);
    assert.equal(execRes.needs_manual_count, 3);

    const { rows: [cleanWaAfter] } = await setup.query(
      "select worker_id from public.worker_accounts where worker_account_id = $1::uuid",
      [cleanAcc.workerAccountId],
    );
    assert.equal(cleanWaAfter.worker_id, execRes.merged_items[0].worker_id);

    // Direct check of worker_identity__internal_auto_link_worker_account_entry returns false on conflicted entry
    const wpAutoConflict = await seedProfile({ displayName: "Auto Link Conf", cccd: "009096000035", dob: "1995-05-05" });
    const wpOther2 = await seedProfile({ displayName: "Other Profile 2", cccd: "009096000092", dob: "1995-06-06" });
    const epAutoConflict = await seedEntry({ workerId: wpAutoConflict.worker_id, cccd: "009096000035", displayName: "Auto Link Conf" });
    await seedWorkerAccount({ cccd: "009096000035", displayName: "Auto Link Other", workerId: wpOther2.worker_id });
    const { rows: [autoRes] } = await setup.query(
      "select public.worker_identity__internal_auto_link_worker_account_entry($1::uuid) as linked",
      [epAutoConflict.entryId],
    );
    assert.equal(autoRes.linked, false);
  });


  it("Keeps the hold open when rebinding would hide an already verified episode outside the hold", async () => {
    await clearOpenReviewHolds();
    const cccd = "009096000085";
    const held = await seedEntry({ cccd, displayName: "Hồ Sơ Thử", projectId: PRJ_A });
    const verified = await seedEntry({ cccd, displayName: "Hồ Sơ Thử", projectId: PRJ_B });
    const holdId = await seedLegacyHold({ cccd, sourceEntryIds: [held.entryId] });
    const account = await seedWorkerAccount({
      cccd,
      verifiedEntryIds: [verified.entryId],
      mappingReviewReason: "IDENTITY_REVIEW_HOLD_OPEN",
    });
    const { rows: [user] } = await setup.query(
      "select auth_subject from public.direct_entry_app_users where app_user_id=$1",
      [account.appUserId],
    );
    const portalArgs = [user.auth_subject, account.appUserId, 1, 25];
    const portalCasts = ["uuid", "uuid", "integer", "integer"];
    const before = await serviceRpc("worker_portal_list_episodes", portalArgs, portalCasts);
    assert.deepEqual(before.episodes.map(episode => episode.entry_id), [verified.entryId]);

    for (const dryRun of [true, false]) {
      const result = await serviceRpc(
        "worker_identity_auto_merge_legacy_holds",
        [OWNER.app, dryRun, null],
        ["uuid", "boolean", "text"],
      );
      const skipped = result.skipped_items.find(item => item.hold_id === holdId);
      assert.equal(skipped?.reason, "ACCOUNT_LINK_CONFLICT");
      assert.equal(skipped?.acct_reason, "ACCOUNT_HAS_UNLINKED_VERIFIED_HISTORY");
      assert.equal(result.merged_count, 0);
    }

    const after = await serviceRpc("worker_portal_list_episodes", portalArgs, portalCasts);
    assert.deepEqual(after.episodes.map(episode => episode.entry_id), [verified.entryId]);
    const { rows: [state] } = await setup.query(
      `select h.hold_status, wa.worker_id, mr.review_status
         from public.worker_identity_review_holds h
         join public.worker_accounts wa on wa.worker_account_id=$2
         join public.worker_account_mapping_reviews mr using(worker_account_id)
        where h.hold_id=$1`,
      [holdId, account.workerAccountId],
    );
    assert.deepEqual(state, { hold_status: "OPEN", worker_id: null, review_status: "OPEN" });
  });

  it("5. Converges cleanly under two concurrent Promise.all auto-merge calls with 0 errors and 1 profile per CCCD", async () => {
    await clearOpenReviewHolds();

    const cccd1 = "009096000041";
    const cccd2 = "009096000042";
    const e1a = await seedEntry({ cccd: cccd1, displayName: "Concurrent One", dob: "1990-01-01", projectId: PRJ_A });
    const e1b = await seedEntry({ cccd: cccd1, displayName: "Concurrent One", dob: "01/01/1990", projectId: PRJ_B });
    const e2a = await seedEntry({ cccd: cccd2, displayName: "Concurrent Two", dob: "1991-02-02", projectId: PRJ_A });
    await seedLegacyHold({ holdReason: "LEGACY_IDENTITY_CONFLICT", cccd: cccd1, sourceEntryIds: [e1a.entryId, e1b.entryId] });
    await seedLegacyHold({ holdReason: "LEGACY_IDENTITY_CONFLICT", cccd: cccd2, sourceEntryIds: [e2a.entryId] });

    const c1 = await connect(port, "r4_conc_1");
    const c2 = await connect(port, "r4_conc_2");
    clients.push(c1, c2);

    const [r1, r2] = await Promise.all([
      roleRpcOn(c1, "service_role", "worker_identity_auto_merge_legacy_holds", [OWNER.app, false, "Race 1"], ["uuid", "boolean", "text"]),
      roleRpcOn(c2, "service_role", "worker_identity_auto_merge_legacy_holds", [OWNER.app, false, "Race 2"], ["uuid", "boolean", "text"]),
    ]);

    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r1.merged_count + r2.merged_count, 2);
    assert.equal(r1.remaining_open_holds_count, 0);
    assert.equal(r2.remaining_open_holds_count, 0);

    const { rows: profiles } = await setup.query(
      `select national_id_normalized, count(*)::integer as cnt
         from public.worker_profiles
        where national_id_normalized = any($1::text[])
          and merged_into_worker_id is null
        group by national_id_normalized`,
      [[cccd1, cccd2]],
    );
    assert.equal(profiles.length, 2);
    for (const p of profiles) {
      assert.equal(p.cnt, 1);
    }
  });

  it("6. Rejects unauthorized actor with 42501 on preview & execute and enforces service_role-only ACL", async () => {
    for (const dryRun of [true, false]) {
      await assert.rejects(
        serviceRpc("worker_identity_auto_merge_legacy_holds", [OTHER_USER.app, dryRun, null], ["uuid", "boolean", "text"]),
        (err) => err.code === "42501" && /WORKER_REVIEW_HOLD_ACCESS_DENIED/.test(err.message),
      );
      await assert.rejects(
        serviceRpc("worker_identity_auto_merge_legacy_holds", [null, dryRun, null], ["uuid", "boolean", "text"]),
        (err) => err.code === "42501" && /WORKER_REVIEW_HOLD_ACCESS_DENIED/.test(err.message),
      );
    }

    for (const role of ["anon", "authenticated"]) {
      await assert.rejects(
        roleRpcOn(setup, role, "worker_identity_auto_merge_legacy_holds", [OWNER.app, true, null], ["uuid", "boolean", "text"]),
        /permission denied/i,
      );
      await assert.rejects(
        roleRpcOn(setup, role, "worker_identity__internal_check_account_link_conflicts", ["009096000001", null, []], ["text", "uuid", "uuid[]"]),
        /permission denied/i,
      );
      await assert.rejects(
        roleRpcOn(setup, role, "worker_identity__internal_evaluate_legacy_hold_cluster", [nextUuid()], ["uuid"]),
        /permission denied/i,
      );
    }
  });
});
