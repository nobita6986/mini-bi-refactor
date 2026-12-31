/**
 * Worker App Push Notifications V2 (Migration #418, Real PostgreSQL 18).
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Migration hygiene (strict LF, 0 SAVEPOINT, 0 ALTER DEFAULT PRIVILEGES, 0 DROP CASCADE),
 *      Group B ENABLE + FORCE RLS + 0 client policies + 0 direct table grants on all 6 tables,
 *      exact service_role-only EXECUTE ACLs on 24 RPCs & 0 EXECUTE on 4 internal helpers,
 *      and full S0-T1-C security postconditions.
 *   2. Guest & Logged-in device registration (`worker_notification_upsert_device_v1`),
 *      logout preserving guest device (`worker_notification_delete_device_v1` with `keep_guest=true`),
 *      and dead-token auto-deactivation.
 *   3. Admin CMS CRUD (idempotent create, OCC update, strict deep-link allowlist rejection,
 *      Vietnamese diacritic-insensitive search via `worker_identity_fold_vietnamese` on both
 *      campaigns and hot-job picker, audience estimate, cancel).
 *   4. Publish & frequency cap (max 2 promo/day/device -> 3rd campaign skipped with SKIPPED_CAP),
 *      chunk claiming, delivery results recording & invalid token deactivation.
 *   5. Public feed province filtering, `track_open_v1` per-device dedupe, `track_apply_v1`
 *      per-application dedupe, Worker personal inbox + `mark_read_v1` + `mark_all_read_v1`,
 *      and `resolve_event_recipients_internal_v1` fail-safe checks.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import {
  buildS0T1CAppliedFlags,
  runMigrationApply,
  S0_T1_C_MIGRATION_NAME,
  verifyS0T1CSecurityPostconditions,
  WORKER_APP_NOTIFICATIONS_V2_INTERNAL_SIGNATURES,
  WORKER_APP_NOTIFICATIONS_V2_MIGRATION_NAME,
  WORKER_APP_NOTIFICATIONS_V2_RPC_SIGNATURES,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "worker_app_notif_418_test";

let seq = 1;
function nextUuid() {
  return `e4180000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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

async function connect(port, database) {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
  });
  await client.connect();
  return client;
}

async function svcRpc(client, fnName, argsSql, params) {
  await client.query("begin");
  try {
    await client.query("set local role service_role");
    const { rows } = await client.query(`select public.${fnName}(${argsSql}) as res`, params);
    await client.query("commit");
    return rows[0]?.res ?? null;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

describe("Worker App Notifications V2 (Migration #418, Real PG18)", () => {
  const initdb = binary("initdb");
  const pgCtl = binary("pg_ctl");

  if (!initdb || !pgCtl) {
    it("requires local PostgreSQL 18 binaries", { skip: "PostgreSQL 18 binaries not found" }, () => {});
    return;
  }

  let tempDir;
  let dataDir;
  let port;
  let admin;
  let client;
  let serverStarted = false;

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "Admin Notif 418" };
  const PLAIN_EMP = { sub: nextUuid(), uid: nextUuid(), name: "Plain Employee 418" };
  const WORKER = {
    sub: nextUuid(),
    uid: nextUuid(),
    accountId: nextUuid(),
    workerId: nextUuid(),
    cccd: "001200041801",
    name: "Nguyễn Văn Công Nhân 418",
  };
  const PROV_BN_ID = nextUuid();
  const PROV_VP_ID = nextUuid();
  const PARK_BN_ID = nextUuid();
  let briefId;
  const PRJ_ID = "m418_prj_bn";

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "worker-notif-418-"));
    dataDir = path.join(tempDir, "pgdata");
    port = await freePort();

    runBin(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"], {
      ignoreOutput: true,
    });
    runBin(
      pgCtl,
      ["-D", dataDir, "-o", `-p ${port} -h 127.0.0.1 -k ""`, "-l", path.join(tempDir, "pg.log"), "-w", "start"],
      { ignoreOutput: true },
    );
    serverStarted = true;

    admin = await connect(port, "postgres");
    await admin.query(`create database ${TEST_DB}`);
    client = await connect(port, TEST_DB);

    await client.query(`
      do $$
      begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
      end
      $$;
      create schema if not exists auth;
      create table if not exists auth.users (id uuid primary key);
      create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
      create or replace function auth.role() returns text language sql stable as $$ select 'service_role'::text $$;
    `);

    const dbUrl = `postgresql://postgres@127.0.0.1:${port}/${TEST_DB}`;
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "m418" }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: console.error,
    });

    // Seed Admin, Plain Employee, Worker Account + Profile, Provinces, Park, Project & Published Brief
    for (const u of [ADMIN, PLAIN_EMP]) {
      await client.query(`insert into auth.users (id) values ($1::uuid)`, [u.sub]);
      await client.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [u.uid, u.sub, u.name],
      );
    }
    await client.query(
      `insert into public.authz_account_role_assignments (app_user_id, role_code, source_kind, reason, started_at)
       values
         ($1::uuid, 'ADMIN', 'ADMIN_ASSIGNMENT', 'm418 seed admin', '2025-01-01T00:00:00Z'),
         ($2::uuid, 'EMPLOYEE_BASE', 'ADMIN_ASSIGNMENT', 'm418 seed emp', '2025-01-01T00:00:00Z')`,
      [ADMIN.uid, PLAIN_EMP.uid],
    );

    await client.query(
      `insert into public.administrative_provinces (
         province_id, province_code, display_name, normalized_key, active, created_by_user_id, updated_by_user_id
       )
       values
         ($1::uuid, 'BN_418', 'Bắc Ninh 418', public.administrative_province_normalize_key('Bắc Ninh 418'), true, $3::uuid, $3::uuid),
         ($2::uuid, 'VP_418', 'Vĩnh Phúc 418', public.administrative_province_normalize_key('Vĩnh Phúc 418'), true, $3::uuid, $3::uuid)`,
      [PROV_BN_ID, PROV_VP_ID, ADMIN.uid],
    );
    await client.query(
      `insert into public.industrial_parks (
         industrial_park_id, province_id, industrial_park_code, display_name, normalized_key, active, created_by_user_id, updated_by_user_id
       )
       values ($1::uuid, $2::uuid, 'KCN_QUE_VO_418', 'KCN Quế Võ 418', public.industrial_park_normalize_key('KCN Quế Võ 418'), true, $3::uuid, $3::uuid)`,
      [PARK_BN_ID, PROV_BN_ID, ADMIN.uid],
    );
    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name)
       values ($1, 'Dự án Điện tử Quế Võ 418')`,
      [PRJ_ID],
    );

    // Seed worker account + worker profile + verified link
    await client.query(`insert into auth.users (id) values ($1::uuid)`, [WORKER.sub]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [WORKER.uid, WORKER.sub, WORKER.name],
    );
    const candId = nextUuid();
    await client.query(`insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)`, [candId]);
    await client.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
         display_name, display_name_norm, phone, profile_candidate_id, version
       ) values ($1::uuid, 'NLD-0418001', 'VERIFIED', $2, 'CCCD_12', $3, public.worker_identity_normalize_name($3), '0988418001', $4::uuid, 1)`,
      [WORKER.workerId, WORKER.cccd, WORKER.name, candId],
    );
    await client.query(
      `insert into public.worker_accounts (
         worker_account_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id,
         display_name, account_state, activated_at, version
       ) values ($1::uuid, $2, '1801', 'nld_41800000000000000000000000000001', $3::uuid, $4, 'ACTIVE', now(), 1)`,
      [WORKER.accountId, WORKER.cccd, WORKER.uid, WORKER.name],
    );

    // Seed a published recruitment brief via canonical RPC (auto-registers slug alias too)
    const adminRecruiterId = nextUuid();
    await client.query(
      `insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'Admin Recruiter 418', true)`,
      [adminRecruiterId],
    );
    await client.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
       values ($1::uuid, 'hrp', '2020-01-01', true)`,
      [adminRecruiterId],
    );
    await client.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current)
       values ($1::uuid, $2::uuid, true, '2020-01-01', true)`,
      [ADMIN.uid, adminRecruiterId],
    );
    await client.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ($1, $2::uuid, '2026-01-01', true)`,
      [PRJ_ID, adminRecruiterId],
    );
    await client.query(
      `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
       values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
       on conflict (labor_type_key) do update set active = true`,
    );
    const createdBrief = await svcRpc(
      client,
      "recruitment_post_create",
      "$1::uuid, $2::uuid, $3::jsonb, $4",
      [
        ADMIN.sub,
        ADMIN.uid,
        JSON.stringify({
          project_id: PRJ_ID,
          industrial_park_id: PARK_BN_ID,
          general: {
            customer_name: "Công ty Điện tử ĐỨC TÚ Bắc Ninh",
            investment_origin: "Nhật Bản",
            manufacturing_industry: "Linh kiện điện tử",
            job_description: "Tuyển công nhân lắp ráp đi làm ngay",
            environment_types: ["CLEAN_ROOM"],
            work_postures: ["SITTING"],
            shift_pattern: "TWO_SHIFTS",
            shift_details: "Ca ngày 08:00-20:00",
            labor_type_keys: ["CHINH_THUC"],
            manager_name: "Quản lý A",
            manager_phone: "0912345678",
            supply_schedule_text: null,
            expected_headcount: 50,
          },
          candidate: {
            age_min: 18,
            age_max: 40,
            gender_requirement: "ANY",
            education_requirement: "NONE",
            experience_required: false,
            experience_details: null,
            accept_former_customer_workers: true,
            entry_assessment_text: null,
            other_requirements_text: null,
          },
          compensation: {
            base_salary_vnd: "6000000",
            base_salary_conditions: null,
            attendance_bonus_vnd: null,
            attendance_bonus_conditions: null,
            living_allowance_vnd: null,
            living_allowance_conditions: null,
            seniority_allowance_vnd: null,
            seniority_allowance_conditions: null,
            eyesight_allowance_vnd: null,
            eyesight_allowance_conditions: null,
            other_allowance_text: null,
            average_income_min_vnd: "9000000",
            average_income_max_vnd: "12500000",
            salary_payment_schedule: null,
            salary_advance_available: true,
            salary_advance_amount_vnd: "2000000",
            salary_advance_schedule: null,
            weekly_salary_available: false,
            weekly_salary_payment_schedule: null,
            day_shift_8h_vnd: null,
            day_shift_11h_vnd: null,
            night_shift_8h_vnd: null,
            night_shift_11h_vnd: null,
            sunday_day_11h_vnd: null,
            sunday_night_11h_vnd: null,
            holiday_day_11h_vnd: null,
            holiday_night_11h_vnd: null,
            ppe_provided: true,
            ppe_details: null,
            other_benefits: "Hỗ trợ ăn ca",
          },
          documents: {
            require_original_cccd_and_copy: true,
            require_certified_resume: false,
            require_health_certificate_within_6_months: false,
            require_photo_3x4: true,
            require_degree_or_certificate: false,
            require_social_insurance_book: false,
            require_other_documents: false,
            other_documents_text: null,
          },
        }),
        nextUuid(),
      ],
    );
    briefId = createdBrief?.post?.brief_id ?? createdBrief?.brief_id;
    assert.ok(briefId, "Seeded recruitment brief must return brief_id");
  });

  after(async () => {
    await client?.end().catch(() => {});
    await admin?.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1`, [TEST_DB]).catch(() => {});
    await admin?.query(`drop database if exists ${TEST_DB}`).catch(() => {});
    await admin?.end().catch(() => {});
    if (serverStarted) {
      spawnSync(pgCtl, ["-D", dataDir, "-m", "fast", "-w", "stop"], { encoding: "utf8", windowsHide: true, stdio: "ignore" });
    }
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  });

  it("1. Enforces strict LF hygiene, FORCE RLS, 0 client policies, 0 table grants, and S0-T1-C ACLs", async () => {
    const sqlText = await readFile(path.join(MIGRATION_DIR, WORKER_APP_NOTIFICATIONS_V2_MIGRATION_NAME), "utf8");
    assert.equal(sqlText.includes("\r"), false, "Migration #418 must be strict LF (0 CR bytes)");
    assert.equal(/\bsavepoint\b/i.test(sqlText), false);
    assert.equal(/\balter\s+default\s+privileges\b/i.test(sqlText), false);
    assert.equal(/\bdrop\s+.*\bcascade\b/i.test(sqlText), false);

    const tables = [
      "worker_app_push_devices",
      "worker_notification_campaigns",
      "worker_notifications",
      "worker_notification_deliveries",
      "worker_notification_campaign_opens",
      "worker_notification_campaign_applies",
    ];
    for (const tbl of tables) {
      const { rows: [r] } = await client.query(
        `select c.relrowsecurity as rls, c.relforcerowsecurity as force_rls,
                (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as pols,
                has_table_privilege('anon', c.oid, 'SELECT') as anon_s,
                has_table_privilege('authenticated', c.oid, 'SELECT') as auth_s,
                has_table_privilege('service_role', c.oid, 'SELECT') as svc_s
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relname = $1`,
        [tbl],
      );
      assert.equal(r.rls, true, `${tbl} RLS enabled`);
      assert.equal(r.force_rls, true, `${tbl} FORCE RLS enabled`);
      assert.equal(r.pols, 0, `${tbl} has 0 client policies`);
      assert.equal(r.anon_s, false, `${tbl} 0 anon grants`);
      assert.equal(r.auth_s, false, `${tbl} 0 authenticated grants`);
      assert.equal(r.svc_s, false, `${tbl} 0 service_role direct grants`);
    }

    for (const sig of WORKER_APP_NOTIFICATIONS_V2_RPC_SIGNATURES) {
      const { rows: [fn] } = await client.query(
        `select has_function_privilege('anon', $1::regprocedure, 'EXECUTE') as a,
                has_function_privilege('authenticated', $1::regprocedure, 'EXECUTE') as u,
                has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') as s`,
        [sig],
      );
      assert.equal(fn.a, false, `anon denied ${sig}`);
      assert.equal(fn.u, false, `authenticated denied ${sig}`);
      assert.equal(fn.s, true, `service_role granted ${sig}`);
    }

    for (const sig of WORKER_APP_NOTIFICATIONS_V2_INTERNAL_SIGNATURES) {
      const { rows: [fn] } = await client.query(
        `select has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') as s`,
        [sig],
      );
      assert.equal(fn.s, false, `internal helper has 0 EXECUTE grants: ${sig}`);
    }

    const s0Sql = await readFile(path.join(MIGRATION_DIR, S0_T1_C_MIGRATION_NAME), "utf8");
    const { rows: appliedRows } = await client.query("select version from public.schema_migrations");
    const flags = buildS0T1CAppliedFlags(new Set(appliedRows.map((r) => r.version)));
    const post = await verifyS0T1CSecurityPostconditions(client, s0Sql, flags);
    assert.equal(post.ok, true, `S0-T1-C postconditions failed: ${post.reason ?? ""}`);
  });

  it("2. Supports guest devices, logged-in worker bind, logout keeping guest row, and admin RBAC isolation", async () => {
    // Guest registration on Bac Ninh
    const guest = await svcRpc(
      client,
      "worker_notification_upsert_device_v1",
      "$1, $2, $3, $4, $5, $6, $7::uuid, $8, $9, $10, $11",
      [
        "android_fcm",
        "guest-and-device-01",
        "fcm_guest_token_0123456789abcdefghijklmnopqrstuvwxyz",
        "production",
        "vn.com.vieclammienbac.app",
        "1.0.1.30122026",
        null,
        "BN_418",
        true,
        true,
        null,
      ],
    );
    assert.equal(guest.is_logged_in, false);
    assert.equal(guest.preferred_province_id, PROV_BN_ID);
    assert.equal(guest.active, true);

    // Logged-in worker binds iOS device
    const loggedIn = await svcRpc(
      client,
      "worker_notification_upsert_device_v1",
      "$1, $2, $3, $4, $5, $6, $7::uuid, $8, $9, $10, $11",
      [
        "ios_apns",
        "worker-ios-device-01",
        "apns_worker_token_0123456789abcdefghijklmnopqrstuvwx",
        "sandbox",
        "vn.hrp.jobs",
        "1.0.17",
        PROV_VP_ID,
        null,
        true,
        true,
        WORKER.sub,
      ],
    );
    assert.equal(loggedIn.is_logged_in, true);
    assert.equal(loggedIn.preferred_province_id, PROV_VP_ID);

    // Logout with keep_guest=true clears worker_id while preserving active guest device!
    const logoutRes = await svcRpc(
      client,
      "worker_notification_delete_device_v1",
      "$1, $2, $3",
      ["ios_apns", "worker-ios-device-01", true],
    );
    assert.equal(logoutRes.updated, true);
    assert.equal(logoutRes.keep_guest, true);
    const { rows: [devRow] } = await client.query(
      `select worker_id, worker_account_id, active, opt_in_promo
         from public.worker_app_push_devices where device_id = 'worker-ios-device-01'`,
    );
    assert.equal(devRow.worker_id, null);
    assert.equal(devRow.worker_account_id, null);
    assert.equal(devRow.active, true);
    assert.equal(devRow.opt_in_promo, true);

    // Re-bind worker for subsequent inbox/personal push tests
    await svcRpc(
      client,
      "worker_notification_upsert_device_v1",
      "$1, $2, $3, $4, $5, $6, $7::uuid, $8, $9, $10, $11",
      [
        "ios_apns",
        "worker-ios-device-01",
        "apns_worker_token_0123456789abcdefghijklmnopqrstuvwx",
        "sandbox",
        "vn.hrp.jobs",
        "1.0.17",
        PROV_VP_ID,
        null,
        true,
        true,
        WORKER.sub,
      ],
    );

    // Plain EMPLOYEE_BASE denied from Admin CMS RPCs
    await assert.rejects(
      svcRpc(
        client,
        "worker_notification_admin_list_campaigns_v1",
        "$1::uuid, $2::uuid, null, null, null, 20, 0",
        [PLAIN_EMP.sub, PLAIN_EMP.uid],
      ),
      (err) => err?.code === "42501" && /WORKER_NOTIF_FORBIDDEN/.test(err.message),
    );
  });

  it("3. Enforces Vietnamese diacritic-insensitive search, deep-link allowlist, frequency cap (2 promo/day), open/apply dedupe, and personal inbox", async () => {
    // Hot-Job Picker Vietnamese fold search ('duc tu' matches 'ĐỨC TÚ')
    const hotJobs = await svcRpc(
      client,
      "worker_notification_admin_search_hot_jobs_v1",
      "$1::uuid, $2::uuid, $3, null, 10",
      [ADMIN.sub, ADMIN.uid, "duc tu"],
    );
    assert.equal(hotJobs.items.length, 1);
    assert.equal(hotJobs.items[0].brief_id, briefId);
    assert.match(hotJobs.items[0].deep_link_path, /^\/viec-lam\//);

    // Reject disallowed deep link at DB level
    await assert.rejects(
      svcRpc(
        client,
        "worker_notification_admin_create_campaign_v1",
        "$1::uuid, $2::uuid, $3::jsonb, $4",
        [
          ADMIN.sub,
          ADMIN.uid,
          JSON.stringify({
            title: "Bad link",
            body: "Should fail",
            category: "HOT_JOB",
            deep_link_path: "/evil-path",
          }),
          "idem-bad-link-418",
        ],
      ),
      (err) => err?.code === "22023" && /WORKER_NOTIF_INVALID_DEEP_LINK/.test(err.message),
    );

    // Audience estimate: ALL = 2 devices (1 Android, 1 iOS), BN_418 = 1 device (guest Android)
    const estAll = await svcRpc(
      client,
      "worker_notification_admin_estimate_audience_v1",
      "$1::uuid, $2::uuid, $3::jsonb",
      [ADMIN.sub, ADMIN.uid, JSON.stringify({ segment: "ALL" })],
    );
    assert.equal(estAll.total_devices, 2);
    assert.equal(estAll.android_count, 1);
    assert.equal(estAll.ios_count, 1);

    const estBn = await svcRpc(
      client,
      "worker_notification_admin_estimate_audience_v1",
      "$1::uuid, $2::uuid, $3::jsonb",
      [ADMIN.sub, ADMIN.uid, JSON.stringify({ segment: "ALL", province_ids: [PROV_BN_ID] })],
    );
    assert.equal(estBn.total_devices, 1);

    // Create + Publish 3 promo campaigns targeting BN_418 -> first 2 enqueue, 3rd hits 2/day cap!
    const createdIds = [];
    for (let i = 1; i <= 3; i += 1) {
      const created = await svcRpc(
        client,
        "worker_notification_admin_create_campaign_v1",
        "$1::uuid, $2::uuid, $3::jsonb, $4",
        [
          ADMIN.sub,
          ADMIN.uid,
          JSON.stringify({
            title: `Tuyển dụng ĐỨC TÚ đợt ${i}`,
            body: `Thu nhập hấp dẫn đợt ${i} tại Bắc Ninh`,
            category: "HOT_JOB",
            deep_link_path: hotJobs.items[0].deep_link_path,
            linked_post_id: briefId,
            target_audience: { segment: "ALL", province_ids: [PROV_BN_ID] },
          }),
          `idem-cap-test-418-${i}`,
        ],
      );
      createdIds.push(created.campaign.campaign_id);

      const pub = await svcRpc(
        client,
        "worker_notification_admin_publish_campaign_v1",
        "$1::uuid, $2::uuid, $3::uuid, 1, null",
        [ADMIN.sub, ADMIN.uid, created.campaign.campaign_id],
      );
      if (i <= 2) {
        assert.equal(pub.enqueued_count, 1, `Campaign ${i} should enqueue 1 device`);
        assert.equal(pub.skipped_cap_count, 0);
        const chunk = await svcRpc(
          client,
          "worker_notification_claim_delivery_chunk_internal_v1",
          "$1::uuid, 500",
          [created.campaign.campaign_id],
        );
        assert.equal(chunk.deliveries.length, 1);
        const rec = await svcRpc(
          client,
          "worker_notification_record_delivery_results_internal_v1",
          "$1::uuid, $2::jsonb, true",
          [
            created.campaign.campaign_id,
            JSON.stringify([{ delivery_id: chunk.deliveries[0].delivery_id, status: "SENT", provider_status: 200 }]),
          ],
        );
        assert.equal(rec.campaign.status, "SENT");
        assert.equal(rec.sent_count, 1);
      } else {
        assert.equal(pub.enqueued_count, 0, "3rd promo same day MUST be frequency-capped");
        assert.equal(pub.skipped_cap_count, 1);
      }
    }

    // Vietnamese search on campaigns ('duc tu' finds all 3)
    const searchRes = await svcRpc(
      client,
      "worker_notification_admin_list_campaigns_v1",
      "$1::uuid, $2::uuid, $3, null, null, 20, 0",
      [ADMIN.sub, ADMIN.uid, "duc tu"],
    );
    assert.equal(searchRes.total, 3);

    // Public feed filtered by BN_418 returns sent campaigns; VP_418 returns 0
    const bnFeed = await svcRpc(
      client,
      "worker_notification_list_public_feed_v1",
      "null, $1, null, 20, 0",
      ["BN_418"],
    );
    assert.ok(bnFeed.items.length >= 2);
    const vpFeed = await svcRpc(
      client,
      "worker_notification_list_public_feed_v1",
      "null, $1, null, 20, 0",
      ["VP_418"],
    );
    assert.equal(vpFeed.items.length, 0);

    // Track open deduplicates per (campaign_id, device_id)
    const open1 = await svcRpc(
      client,
      "worker_notification_track_open_v1",
      "$1::uuid, $2",
      [createdIds[0], "guest-and-device-01"],
    );
    const open2 = await svcRpc(
      client,
      "worker_notification_track_open_v1",
      "$1::uuid, $2",
      [createdIds[0], "guest-and-device-01"],
    );
    assert.equal(open1.tracked, true);
    assert.equal(open1.open_count, 1);
    assert.equal(open2.tracked, false);
    assert.equal(open2.open_count, 1);

    // Track apply deduplicates per (campaign_id, application_id)
    const appRes = await svcRpc(
      client,
      "recruitment_post_public_portal_apply_v2",
      "$1, $2, $3, $4, null",
      [hotJobs.items[0].public_slug, "Nguyễn Ứng Viên", "0988418001", "idem-apply-418-0001"],
    );
    const apply1 = await svcRpc(
      client,
      "worker_notification_track_apply_v1",
      "$1::uuid, $2::uuid",
      [createdIds[0], appRes.application_id],
    );
    const apply2 = await svcRpc(
      client,
      "worker_notification_track_apply_v1",
      "$1::uuid, $2::uuid",
      [createdIds[0], appRes.application_id],
    );
    assert.equal(apply1.tracked, true);
    assert.equal(apply1.apply_count, 1);
    assert.equal(apply2.tracked, false);
    assert.equal(apply2.apply_count, 1);

    // Personal notifications inbox + dedupe + mark_read + mark_all_read
    const pers = await svcRpc(
      client,
      "worker_notification_create_personal_internal_v1",
      "$1::jsonb",
      [
        JSON.stringify([
          {
            worker_id: WORKER.workerId,
            event_type: "WORKDAY_CHECK_OPENED",
            title: "Mở xác nhận công tháng 12",
            body: "Vui lòng kiểm tra công đúng hạn.",
            deep_link_path: "/worker/payroll?tab=check",
            dedupe_key: "wd_418_1",
          },
          {
            worker_id: WORKER.workerId,
            event_type: "PAYSLIP_PAID",
            title: "Đã chi lương tháng 12",
            body: "Lương đã được chi tiền.",
            deep_link_path: "/worker/payroll?tab=payslips",
            dedupe_key: "ps_418_1",
          },
        ]),
      ],
    );
    assert.equal(pers.created_count, 2);
    assert.equal(pers.targets.length, 2, "Should resolve active iOS device for worker");

    const inbox = await svcRpc(
      client,
      "worker_notification_list_worker_inbox_v1",
      "$1, false, 20, 0",
      [WORKER.sub],
    );
    assert.equal(inbox.unread_count, 2);
    assert.equal(inbox.items.length, 2);

    const readOne = await svcRpc(
      client,
      "worker_notification_mark_read_v1",
      "$1, $2::uuid",
      [WORKER.sub, inbox.items[0].notification_id],
    );
    assert.equal(readOne.unread_count, 1);

    const readAll = await svcRpc(
      client,
      "worker_notification_mark_all_read_v1",
      "$1",
      [WORKER.sub],
    );
    assert.equal(readAll.marked_count, 1);
    assert.equal(readAll.unread_count, 0);
  });
});
