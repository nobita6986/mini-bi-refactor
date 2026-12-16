/**
 * Worker Complaints & Job Referrals (Đợt 1) — Real PostgreSQL 18 Acceptance Suite.
 *
 * Pure ESM (`node --conditions=react-server --experimental-strip-types --test scripts/worker-complaints-and-referrals-db.test.mjs`).
 * Covers Migration #359 end-to-end against native PostgreSQL 18 + real TypeScript repository/projectors
 * to guarantee ZERO SQL-to-TS contract drift:
 *   1. Migration hygiene (strict LF 0 CR bytes, zero '@'), FORCE RLS + 0 policies + 0 client/service grants
 *      on all 4 new tables & 1 sequence, 15 service_role-only public RPCs, 8 zero-grant internal helpers.
 *   2. `worker_accounts.referral_code` backfill, format `^GT-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$`,
 *      auto-generation on insert, and immutability trigger (`55000 WORKER_REFERRAL_CODE_IMMUTABLE`).
 *   3. Complaints lifecycle: verified `entry_id`, 0..3 photos (`>3` rejected), invalid `entry_id` rejected,
 *      idempotency replay & payload conflict, `.MS"Z"` UTC timestamps, worker replies (`OPEN`/`IN_PROGRESS` ok,
 *      `RESOLVED`/`REJECTED` -> `WORKER_COMPLAINT_CLOSED`), `INTERNAL_ONLY` & `sender_app_user_id` NEVER leaked.
 *   4. Hard RBAC & PM Isolation:
 *      - `PROJECT_MANAGER` category & `is_confidential_to_pm=true` force `HR_BOD_ONLY` (DB CHECK enforces).
 *      - Effective PM of PRJ_A sees ONLY `PROJECT_AND_HR` for PRJ_A; NEVER PRJ_B, NEVER `HR_BOD_ONLY`,
 *        NEVER null-project complaints; direct detail/update/message/photo calls on `HR_BOD_ONLY` raise `42501`.
 *      - HR/BoD/Admin sees ALL, updates status & `resolution_summary` (including clearing to null) with OCC,
 *        and escalates `PROJECT_AND_HR` -> `HR_BOD_ONLY` (revoking PM access immediately).
 *      - Non-HR/non-PM staff & CRM Agent get `42501` on complaints; CRM Agent can read `bi_list_referrals`.
 *   5. Job Referrals (DIRECT_FORM + REFERRAL_LINK + CRM WEB_PORTAL integration):
 *      - Direct form ingests into `crm_contacts` + `crm_care_cycles` (`source_channel = 'WEB_PORTAL'`,
 *        `crm_lead_sources.raw_context` carries full referral attribution), ZERO finance impact, masked phone.
 *      - Self-referral blocked (`WORKER_REFERRAL_SELF_FORBIDDEN`), 30-day duplicate blocked (`WORKER_REFERRAL_DUPLICATE_ACTIVE`),
 *        different worker allowed, idempotency replay & conflict enforced.
 *      - Derived `progress_status` tracks CRM stage (`NEW`->`SUBMITTED`, `CONTACTING`/`INTERVIEW_SCHEDULED`/`PENDING_INTAKE`->`CONTACTING`,
 *        `CONVERTED`->`HIRED`, `CLOSED_NO_CONVERT`->`NOT_ELIGIBLE`).
 *      - `recruitment_post_public_portal_apply_v2` with valid `ref_code` creates `REFERRAL_LINK` referral + exact 4-key response;
 *        invalid `ref_code`, locked worker account, and self-referral ALL fail-open (application succeeds, 0 referral row).
 *      - Legacy 4-arg `recruitment_post_public_portal_apply_v1` stays 100% intact.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { quickApplyResultSchema } from "../src/lib/portal/jobs-contract.ts";
import { createWorkerComplaintsRepository } from "../src/lib/worker-complaints/repository.ts";
import { createWorkerReferralsRepository } from "../src/lib/worker-referrals/repository.ts";
import {
  WORKER_COMPLAINTS_AND_REFERRALS_INTERNAL_SIGNATURES,
  WORKER_COMPLAINTS_AND_REFERRALS_MIGRATION_NAME,
  WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES,
  WORKER_COMPLAINTS_GOVERNANCE_V2_INTERNAL_SIGNATURES,
  WORKER_COMPLAINTS_GOVERNANCE_V2_MIGRATION_NAME,
  WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES,
  WORKER_COMPLAINTS_INTAKE_REFINEMENTS_MIGRATION_NAME,
  runMigrationApply,
} from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");
const TEST_DB = "worker_complaints_referrals_test";
const ISO_MS_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const REFERRAL_CODE_RE = /^GT-[23456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/;

let seq = 1;
function nextUuid() {
  return `e5000000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}

function sha256Hex(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

function binary(name) {
  const binDir =
    process.platform === "win32"
      ? (process.env.P3_1_W02A_PG_BIN ?? "C:\\Program Files\\PostgreSQL\\18\\bin")
      : (process.env.P3_1_W02A_PG_BIN ?? "");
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

/**
 * Direct PG18 RpcInvoker bridging `createWorkerComplaintsRepository` &
 * `createWorkerReferralsRepository` directly to real PostgreSQL `service_role` RPCs!
 */
function createPgRpcInvoker(client) {
  return async (name, args) => {
    const entries = Object.entries(args);
    const params = [];
    const argParts = entries.map(([key, value]) => {
      if (value !== null && typeof value === "object") {
        params.push(JSON.stringify(value));
        return `${key} => $${params.length}::jsonb`;
      }
      params.push(value ?? null);
      return `${key} => $${params.length}`;
    });
    await client.query("begin");
    try {
      await client.query("set local role service_role");
      const { rows } = await client.query(
        `select public.${name}(${argParts.join(", ")}) as res`,
        params,
      );
      await client.query("commit");
      return { data: rows[0]?.res ?? null, error: null };
    } catch (err) {
      await client.query("rollback").catch(() => {});
      return {
        data: null,
        error: {
          code: err?.code ?? null,
          message: err?.message ?? String(err),
        },
      };
    }
  };
}

function makeBriefPayload(projectId, parkId, customerName) {
  return {
    project_id: projectId,
    industrial_park_id: parkId,
    general: {
      customer_name: customerName,
      investment_origin: "Nhật Bản",
      manufacturing_industry: "Linh kiện điện tử",
      job_description: "Lắp ráp linh kiện điện tử phòng sạch",
      environment_types: ["CLEAN_ROOM"],
      work_postures: ["SITTING"],
      shift_pattern: "TWO_SHIFTS",
      shift_details: null,
      manager_name: "Quản lý Alpha",
      manager_phone: "0911222333",
      labor_type_keys: ["CHINH_THUC"],
      supply_schedule_text: null,
      expected_headcount: 25,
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
      base_salary_vnd: "6500000",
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
      average_income_max_vnd: "12000000",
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
      ppe_provided: false,
      ppe_details: null,
      other_benefits: null,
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
  };
}

describe("Worker Complaints & Job Referrals — Migration #359 (PostgreSQL 18)", () => {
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
  let complaintsRepo;
  let referralsRepo;

  const ADMIN = { sub: nextUuid(), uid: nextUuid(), name: "System Admin" };
  const HR_VIEWER = { sub: nextUuid(), uid: nextUuid(), name: "HR Chuyen Trach" };
  const PM_A = { sub: nextUuid(), uid: nextUuid(), name: "QLDA Du An A" };
  const PM_B = { sub: nextUuid(), uid: nextUuid(), name: "QLDA Du An B" };
  const CRM_AGENT = { sub: nextUuid(), uid: nextUuid(), name: "Telesale CRM" };
  const PLAIN_STAFF = { sub: nextUuid(), uid: nextUuid(), name: "Nhan Vien Thuong" };

  const WORKER_1 = { sub: nextUuid(), uid: nextUuid(), waId: nextUuid(), name: "Nguyen Van Mot" };
  const WORKER_2 = { sub: nextUuid(), uid: nextUuid(), waId: nextUuid(), name: "Tran Thi Hai" };
  const WORKER_LOCKED = { sub: nextUuid(), uid: nextUuid(), waId: nextUuid(), name: "Le Van Khoa" };

  const PRJ_A = "wcr_prj_alpha";
  const PRJ_B = "wcr_prj_beta";

  let teamAId;
  let recPmAId;
  let recPmBId;
  let worker1Id;
  let worker2Id;
  let entryW1AId;
  let entryW1BId;
  let entryW2AId;
  let briefAId;
  let slugA;

  async function seedInternalUser(u, empCode, deptId, phone = null) {
    await client.query(`insert into auth.users (id) values ($1::uuid) on conflict do nothing`, [u.sub]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [u.uid, u.sub, u.name],
    );
    const personId = nextUuid();
    await client.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, phone, joined_on, status, version)
       values ($1::uuid, $2, $3, $4, '2025-01-01', 'ACTIVE', 1)`,
      [personId, empCode, u.name, phone],
    );
    await client.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'wcr link')`,
      [u.uid, personId],
    );
    await client.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'wcr dept')`,
      [personId, deptId],
    );
  }

  async function seedWorkerAccount(w, cccd12, last4, loginCode, accountState = "ACTIVE") {
    await client.query(`insert into auth.users (id) values ($1::uuid) on conflict do nothing`, [w.sub]);
    await client.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
      [w.uid, w.sub, w.name, accountState === "ACTIVE"],
    );
    await client.query(
      `insert into public.worker_accounts (
         worker_account_id, cccd_normalized, cccd_last4, internal_login_code, app_user_id,
         display_name, account_state, activated_at, locked_at, locked_by_app_user_id, lock_reason
       ) values (
         $1::uuid, $2, $3, $4, $5::uuid, $6, $7, now(),
         case when $7 = 'LOCKED' then now() else null end,
         case when $7 = 'LOCKED' then $8::uuid else null end,
         case when $7 = 'LOCKED' then 'test locked account' else null end
       )`,
      [w.waId, cccd12, last4, loginCode, w.uid, w.name, accountState, ADMIN.uid],
    );
  }

  async function seedWorkerEntry({
    workerId,
    workerCode,
    fullName,
    cccd12,
    phone,
    projectId,
    recId,
    createdByUid,
    empCode,
    waId,
  }) {
    const candidateId = nextUuid();
    const submissionId = nextUuid();
    const entryId = nextUuid();

    await client.query("begin");
    await client.query(`insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)`, [
      candidateId,
    ]);
    await client.query(
      `insert into public.worker_profiles (
         worker_id, worker_code, identity_status, national_id_normalized, national_id_kind,
         display_name, display_name_norm, phone, profile_candidate_id, version
       ) values ($1::uuid, $2, 'VERIFIED', $3, 'CCCD_12', $4, public.worker_identity_normalize_name($4), $5, $6::uuid, 1)
       on conflict (worker_id) do nothing`,
      [workerId, workerCode, cccd12, fullName, phone, candidateId],
    );
    await client.query(
      `insert into public.direct_entry_submissions (submission_id, created_by_user_id, state, version)
       values ($1::uuid, $2::uuid, 'DRAFT', 1)`,
      [submissionId, createdByUid],
    );
    const details = {
      display_name: fullName,
      date_of_birth: { state: "provided", value: "1996-05-05" },
      national_id: { state: "provided", value: cccd12 },
      address: { state: "provided", value: "Bac Ninh" },
      phone: { state: "provided", value: phone },
    };
    await client.query(
      `insert into public.direct_entries (
         entry_id, submission_id, candidate_id, created_by_user_id, project_id,
         first_work_date, employee_code, worker_details, recruiter_id, team_id,
         provider_type, labor_type, worker_id, version
       ) values ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, '2026-10-01', $6, $7::jsonb, $8::uuid, $9::uuid, 'hrp', 'TEMPORARY', $10::uuid, 1)`,
      [entryId, submissionId, candidateId, createdByUid, projectId, empCode, JSON.stringify(details), recId, teamAId, workerId],
    );
    await client.query(
      `update public.direct_entry_submissions set state = 'SUBMITTED', submitted_at = now(), version = 2 where submission_id = $1::uuid`,
      [submissionId],
    );
    await client.query(
      `insert into public.worker_account_entry_links (
         worker_account_id, entry_id, link_state,
         verified_cccd_snapshot, verified_entry_version, verified_at, verified_by_app_user_id
       ) values ($1::uuid, $2::uuid, 'VERIFIED', $3, 1, now(), $4::uuid)
       on conflict do nothing`,
      [waId, entryId, cccd12, ADMIN.uid],
    );
    await client.query("commit");
    return entryId;
  }

  before(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "wcr-pg18-"));
    dataDir = path.join(tempDir, "data");
    port = await freePort();

    runBin(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"], {
      ignoreOutput: true,
    });
    runBin(
      pgCtl,
      ["-D", dataDir, "-l", path.join(tempDir, "pg.log"), "-w", "-o", `-F -k "" -h 127.0.0.1 -p ${port}`, "start"],
      { ignoreOutput: true },
    );
    serverStarted = true;

    admin = await connect(port, "postgres");
    await admin.query(`create database ${TEST_DB}`);

    client = await connect(port, TEST_DB);
    await client.query(
      "create role anon nologin; create role authenticated nologin;"
        + " create role service_role nologin bypassrls;"
        + " create schema auth; create table auth.users (id uuid primary key);"
        + " create table public.schema_migrations (version text primary key, checksum text not null, applied_at timestamptz not null default now());",
    );

    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({
        databaseUrl: `postgresql://postgres@127.0.0.1:${port}/${TEST_DB}`,
        projectRef: "local",
        usesPooler: false,
      }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: console.error,
    });

    const rpcInvoker = createPgRpcInvoker(client);
    complaintsRepo = createWorkerComplaintsRepository(rpcInvoker);
    referralsRepo = createWorkerReferralsRepository(rpcInvoker);

    const { rows: deptRows } = await client.query(
      `select department_id::text as id, system_key from public.organization_departments where is_active = true order by system_key nulls last`,
    );
    const deptRecId = deptRows.find((d) => d.system_key === "RECRUITMENT")?.id ?? deptRows[0].id;
    const deptHrId = deptRows.find((d) => d.system_key === "HR")?.id ?? deptRecId;

    for (const [u, code, dept, phone] of [
      [ADMIN, "HRP7001", deptHrId, "0988777666"],
      [HR_VIEWER, "HRP7002", deptHrId, "0999888777"],
      [PM_A, "HRP7003", deptRecId, "0911222333"],
      [PM_B, "HRP7004", deptRecId, "0922333444"],
      [CRM_AGENT, "HRP7005", deptRecId, null],
      [PLAIN_STAFF, "HRP7006", deptRecId, null],
    ]) {
      await seedInternalUser(u, code, dept, phone);
    }

    // Grant SYSTEM_ADMIN to ADMIN
    await client.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
       select g.group_id, $1::uuid, now() - interval '1 day', $1::uuid
         from public.authz_user_groups g
        where g.is_system_admin = true`,
      [ADMIN.uid],
    );

    // Grant HR_REPORT_VIEWER to HR_VIEWER, CRM_AGENT to CRM_AGENT
    for (const [code, deptId, modCode, roleCode, uid] of [
      ["GRP_WCR_HR", deptHrId, "leave", "HR_REPORT_VIEWER", HR_VIEWER.uid],
      ["GRP_WCR_CRM_AGENT", deptRecId, "crm", "CRM_AGENT", CRM_AGENT.uid],
    ]) {
      const gid = nextUuid();
      await client.query(
        `insert into public.authz_user_groups (group_id, code, name, department_id, team_id, is_system_admin, active)
         values ($1::uuid, $2, $2, $3::uuid, null, false, true)`,
        [gid, code, deptId],
      );
      await client.query(
        `insert into public.authz_user_group_module_roles (group_id, module_code, role_code, started_at, reason)
         values ($1::uuid, $2, $3, now() - interval '1 day', 'wcr test role')`,
        [gid, modCode, roleCode],
      );
      await client.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, started_at, assigned_by_app_user_id)
         values ($1::uuid, $2::uuid, now() - interval '1 day', $3::uuid)`,
        [gid, uid, ADMIN.uid],
      );
    }

    await client.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Du an Alpha', true, 1), ($2, 'Du an Beta', true, 1)`,
      [PRJ_A, PRJ_B],
    );
    await client.query(
      `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
       values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
       on conflict (labor_type_key) do update set active = true`,
    );

    teamAId = nextUuid();
    await client.query(
      `insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'WCR_TEAM_A', 'WCR Team A', true)`,
      [teamAId],
    );

    recPmAId = nextUuid();
    recPmBId = nextUuid();
    for (const [recId, user, projectId] of [
      [recPmAId, PM_A, PRJ_A],
      [recPmBId, PM_B, PRJ_B],
    ]) {
      await client.query(
        `insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, $2, true)`,
        [recId, user.name],
      );
      await client.query(
        `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, is_current, valid_from)
         values ($1::uuid, $2::uuid, true, true, '2026-01-01')`,
        [user.uid, recId],
      );
      await client.query(
        `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current)
         values ($1::uuid, 'hrp', '2026-01-01', true)`,
        [recId],
      );
      await client.query(
        `insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current)
         values ($1::uuid, $2::uuid, '2026-01-01', true)`,
        [recId, teamAId],
      );
      await client.query(
        `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
         values ($1, $2::uuid, '2026-01-01', true)`,
        [projectId, recId],
      );
    }

    // Create a PUBLISHED recruitment post for PRJ_A so active_jobs & referral link apply work
    const { rows: parkRows } = await client.query(
      `select industrial_park_id from public.industrial_parks where active = true limit 1`,
    );
    let parkId = parkRows[0]?.industrial_park_id;
    if (!parkId) {
      const provId = nextUuid();
      parkId = nextUuid();
      await client.query(
        `insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'WCR_PROV', 'Bac Ninh')`,
        [provId],
      );
      await client.query(
        `insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'WCR_PARK', $2::uuid, 'KCN Que Vo', true)`,
        [parkId, provId],
      );
    }

    const postA = await svcRpc(
      client,
      "recruitment_post_create",
      "$1::uuid, $2::uuid, $3::jsonb, $4",
      [PM_A.sub, PM_A.uid, JSON.stringify(makeBriefPayload(PRJ_A, parkId, "Cong Ty Dien Tu Alpha")), nextUuid()],
    );
    briefAId = postA.post.brief_id;
    const { rows: aliasRows } = await client.query(
      `select alias_slug from public.recruitment_project_brief_slug_aliases where brief_id = $1::uuid and is_canonical = true`,
      [briefAId],
    );
    slugA = aliasRows[0].alias_slug;

    // Seed 3 workers (2 active, 1 locked)
    await seedWorkerAccount(WORKER_1, "001096000301", "0301", "nld_dddddddddddddddddddddddddddd0301", "ACTIVE");
    await seedWorkerAccount(WORKER_2, "001096000302", "0302", "nld_dddddddddddddddddddddddddddd0302", "ACTIVE");
    await seedWorkerAccount(WORKER_LOCKED, "001096000303", "0303", "nld_dddddddddddddddddddddddddddd0303", "LOCKED");

    worker1Id = nextUuid();
    worker2Id = nextUuid();
    entryW1AId = await seedWorkerEntry({
      workerId: worker1Id,
      workerCode: "NLD-0000301",
      fullName: WORKER_1.name,
      cccd12: "001096000301",
      phone: "0988000301",
      projectId: PRJ_A,
      recId: recPmAId,
      createdByUid: PM_A.uid,
      empCode: "hrp-2026-000301",
      waId: WORKER_1.waId,
    });
    entryW1BId = await seedWorkerEntry({
      workerId: worker1Id,
      workerCode: "NLD-0000301",
      fullName: WORKER_1.name,
      cccd12: "001096000301",
      phone: "0988000301",
      projectId: PRJ_B,
      recId: recPmBId,
      createdByUid: PM_B.uid,
      empCode: "hrp-2026-000302",
      waId: WORKER_1.waId,
    });
    entryW2AId = await seedWorkerEntry({
      workerId: worker2Id,
      workerCode: "NLD-0000302",
      fullName: WORKER_2.name,
      cccd12: "001096000302",
      phone: "0988000302",
      projectId: PRJ_A,
      recId: recPmAId,
      createdByUid: PM_A.uid,
      empCode: "hrp-2026-000303",
      waId: WORKER_2.waId,
    });
  });

  after(async () => {
    await client?.end().catch(() => {});
    await admin?.end().catch(() => {});
    if (serverStarted && pgCtl && dataDir) {
      spawnSync(pgCtl, ["-D", dataDir, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Migration hygiene, FORCE RLS, zero direct grants, public RPCs & zero-grant internal helpers (#359/#360/#361)", async () => {
    for (const migName of [
      WORKER_COMPLAINTS_AND_REFERRALS_MIGRATION_NAME,
      WORKER_COMPLAINTS_INTAKE_REFINEMENTS_MIGRATION_NAME,
      WORKER_COMPLAINTS_GOVERNANCE_V2_MIGRATION_NAME,
    ]) {
      const rawBytes = await readFile(path.join(MIGRATION_DIR, migName));
      assert.equal(rawBytes.includes(0x0d), false, `${migName} must use strict LF (0 CR bytes)`);
      assert.equal(rawBytes.toString("utf8").includes("@"), false, `${migName} must contain zero '@' literals`);
    }

    const tables = [
      "worker_complaints",
      "worker_complaint_photos",
      "worker_complaint_messages",
      "worker_job_referrals",
    ];
    const { rows: rlsRows } = await client.query(
      `select relname, relrowsecurity, relforcerowsecurity
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = any($1::text[])
        order by relname`,
      [tables],
    );
    assert.equal(rlsRows.length, tables.length);
    for (const row of rlsRows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} must ENABLE RLS`);
      assert.equal(row.relforcerowsecurity, true, `${row.relname} must FORCE RLS`);
    }

    const { rows: polRows } = await client.query(
      `select count(*)::int as cnt from pg_policies where schemaname = 'public' and tablename = any($1::text[])`,
      [tables],
    );
    assert.equal(polRows[0].cnt, 0, "Zero permissive client RLS policies allowed");

    const { rows: privRows } = await client.query(
      `select table_name, grantee, privilege_type
         from information_schema.table_privileges
        where table_schema = 'public'
          and table_name = any($1::text[])
          and grantee in ('PUBLIC', 'anon', 'authenticated', 'service_role')`,
      [tables],
    );
    assert.equal(privRows.length, 0, `Direct table grants forbidden: ${JSON.stringify(privRows)}`);

    assert.equal(WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES.length, 15);
    assert.equal(WORKER_COMPLAINTS_AND_REFERRALS_INTERNAL_SIGNATURES.length, 8);
    assert.equal(WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES.length, 4);
    assert.equal(WORKER_COMPLAINTS_GOVERNANCE_V2_INTERNAL_SIGNATURES.length, 4);

    // Verify zero grants on all internal helpers (#359 + #361)
    for (const sig of [
      ...WORKER_COMPLAINTS_AND_REFERRALS_INTERNAL_SIGNATURES,
      ...WORKER_COMPLAINTS_GOVERNANCE_V2_INTERNAL_SIGNATURES,
    ]) {
      const { rows } = await client.query(
        `select has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') as svc,
                has_function_privilege('authenticated', $1::regprocedure, 'EXECUTE') as auth,
                has_function_privilege('anon', $1::regprocedure, 'EXECUTE') as anon,
                has_function_privilege('public', $1::regprocedure, 'EXECUTE') as pub`,
        [sig],
      );
      assert.deepEqual(rows[0], { svc: false, auth: false, anon: false, pub: false }, `Zero grants required on ${sig}`);
    }

    // Verify service_role-only grants on all public RPCs (#359 + #361)
    for (const sig of [
      ...WORKER_COMPLAINTS_AND_REFERRALS_RPC_SIGNATURES,
      ...WORKER_COMPLAINTS_GOVERNANCE_V2_RPC_SIGNATURES,
    ]) {
      const { rows } = await client.query(
        `select has_function_privilege('service_role', $1::regprocedure, 'EXECUTE') as svc,
                has_function_privilege('authenticated', $1::regprocedure, 'EXECUTE') as auth,
                has_function_privilege('anon', $1::regprocedure, 'EXECUTE') as anon,
                has_function_privilege('public', $1::regprocedure, 'EXECUTE') as pub`,
        [sig],
      );
      assert.deepEqual(rows[0], { svc: true, auth: false, anon: false, pub: false }, `service_role-only required on ${sig}`);
    }
  });

  it("2. worker_accounts.referral_code format, uniqueness, and immutability trigger", async () => {
    const { rows } = await client.query(
      `select worker_account_id::text as id, referral_code
         from public.worker_accounts
        where worker_account_id = any($1::uuid[])`,
      [[WORKER_1.waId, WORKER_2.waId, WORKER_LOCKED.waId]],
    );
    assert.equal(rows.length, 3);
    const codes = new Set();
    for (const r of rows) {
      assert.match(r.referral_code, REFERRAL_CODE_RE);
      codes.add(r.referral_code);
    }
    assert.equal(codes.size, 3, "Every worker account must have a unique referral_code");

    // Attempt to mutate referral_code must fail with WORKER_REFERRAL_CODE_IMMUTABLE
    await assert.rejects(
      () =>
        client.query(
          `update public.worker_accounts set referral_code = 'GT-AAAAAAAA' where worker_account_id = $1::uuid`,
          [WORKER_1.waId],
        ),
      /WORKER_REFERRAL_CODE_IMMUTABLE/,
    );
  });

  it("3. Complaints lifecycle, photos cap (0..10), idempotency, closed guard, and ZERO SQL-to-TS drift", async () => {
    // 3a. Initial list via real TS repository returns episodes + zero counts
    const initList = await complaintsRepo.listWorkerComplaints({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      status: null,
      limit: 20,
      offset: 0,
    });
    assert.equal(initList.ok, true);
    assert.equal(initList.data.worker_account_id, WORKER_1.waId);
    assert.equal(initList.data.total, 0);
    assert.equal(initList.data.episodes.length, 2, "Worker 1 has 2 verified episodes");

    // 3b. Cross-worker entry_id rejected (422 WORKER_COMPLAINT_ENTRY_INVALID)
    const badEntry = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "ATTENDANCE",
      title: "Sai cong du an khac",
      description: "Thu gui kem entry_id thuoc ve cong nhan khac trong he thong.",
      entry_id: entryW2AId,
      is_confidential_to_pm: false,
      photos: [],
      idempotency_key: "cmp-bad-entry-000001",
      complaint_id: nextUuid(),
    });
    assert.equal(badEntry.ok, false);
    assert.equal(badEntry.code, "WORKER_COMPLAINT_ENTRY_INVALID");

    // 3b-bis. Category OTHER is rejected on creation (#360)
    const otherRejected = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "OTHER",
      title: null,
      description: "Thu gui loai khieu nai OTHER phai bi chan tu migration 360.",
      entry_id: entryW1AId,
      is_confidential_to_pm: false,
      photos: [],
      idempotency_key: "cmp-other-reject-001",
      complaint_id: nextUuid(),
    });
    assert.equal(otherRejected.ok, false);
    assert.equal(otherRejected.code, "WORKER_COMPLAINT_INVALID_INPUT");

    // 3c. >10 photos rejected, while up to 10 photos succeed (#360)
    const mkPhoto = (idx, cid) => {
      const pid = nextUuid();
      return {
        photo_id: pid,
        sort_order: idx,
        storage_bucket: "hrp-docs",
        storage_key: `production/worker-complaints/${WORKER_1.waId}/${cid}/${pid}.jpg`,
        mime_type: "image/jpeg",
        size_bytes: 2048,
        sha256: sha256Hex(`img-${cid}-${idx}`),
      };
    };
    const cidTooMany = nextUuid();
    const tooMany = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "ATTENDANCE",
      title: null,
      description: "Thu gui 11 anh de kiem tra chan cung tai tang co so du lieu.",
      entry_id: entryW1AId,
      is_confidential_to_pm: false,
      photos: Array.from({ length: 11 }, (_, idx) => mkPhoto(idx + 1, cidTooMany)),
      idempotency_key: "cmp-too-many-photos-01",
      complaint_id: cidTooMany,
    });
    assert.equal(tooMany.ok, false);
    assert.equal(tooMany.code, "WORKER_COMPLAINT_TOO_MANY_PHOTOS");

    // 3c-bis. 10 photos succeed cleanly and auto-generate title server-side (ignoring client title)
    const cidTenPhotos = nextUuid();
    const tenPhotos = Array.from({ length: 10 }, (_, idx) => mkPhoto(idx + 1, cidTenPhotos));
    const createdTen = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "WORKPLACE_ENVIRONMENT",
      title: "Tieu de gia tu client phai bi bo qua",
      description: "Kiem tra dinh kem du 10 anh bang chung moi truong lam viec.",
      entry_id: entryW1AId,
      is_confidential_to_pm: false,
      photos: tenPhotos,
      idempotency_key: "cmp-ten-photos-ok-01",
      complaint_id: cidTenPhotos,
    });
    assert.equal(createdTen.ok, true);
    assert.equal(createdTen.data.complaint.photos.length, 10);
    assert.equal(
      createdTen.data.complaint.title,
      `${WORKER_1.name} - Khiếu nại Môi trường làm việc`,
      "Title must be auto-generated server-side as '<Tên NLĐ> - Khiếu nại <Loại>'",
    );

    // 3d. Create valid PROJECT_AND_HR complaint on PRJ_A with 2 photos + verify idempotent replay + conflict
    const cidAlpha = nextUuid();
    const photosAlpha = [mkPhoto(1, cidAlpha), mkPhoto(2, cidAlpha)];
    const created = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "ATTENDANCE",
      title: null,
      description: "Toi di lam du ngay 10/12 nhung bang cong hien thi thieu 1 cong.",
      entry_id: entryW1AId,
      is_confidential_to_pm: false,
      photos: photosAlpha,
      idempotency_key: "cmp-alpha-idem-00001",
      complaint_id: cidAlpha,
    });
    assert.equal(created.ok, true);
    assert.equal(created.data.idempotent_replay, false);
    assert.equal(created.data.complaint.complaint_id, cidAlpha);
    assert.equal(created.data.complaint.title, `${WORKER_1.name} - Khiếu nại Chấm công`);
    assert.match(created.data.complaint.complaint_code, /^KN-\d{6}-\d{4}$/);
    assert.equal(created.data.complaint.routing_tier, "PROJECT_AND_HR");
    assert.equal(created.data.complaint.project_id, PRJ_A);
    assert.equal(created.data.complaint.photos.length, 2);
    assert.equal(
      created.data.complaint.photos[0].url,
      `/api/worker/complaints/${cidAlpha}/photos/${photosAlpha[0].photo_id}`,
    );
    assert.match(created.data.complaint.created_at, ISO_MS_UTC_RE);
    assert.match(created.data.complaint.updated_at, ISO_MS_UTC_RE);

    // Exact replay returns idempotent_replay: true and same complaint_id (even with different ignored client title)
    const replayed = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "ATTENDANCE",
      title: "Any ignored client title",
      description: "Toi di lam du ngay 10/12 nhung bang cong hien thi thieu 1 cong.",
      entry_id: entryW1AId,
      is_confidential_to_pm: false,
      photos: photosAlpha,
      idempotency_key: "cmp-alpha-idem-00001",
      complaint_id: nextUuid(),
    });
    assert.equal(replayed.ok, true);
    assert.equal(replayed.data.idempotent_replay, true);
    assert.equal(replayed.data.complaint.complaint_id, cidAlpha);

    // Conflicting payload with same idempotency_key raises WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT
    const conflict = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "PAYROLL_ADVANCE",
      title: "Noi dung hoan toan khac",
      description: "Thu dung lai khoa idempotency voi noi dung khiếu nại khac han.",
      entry_id: entryW1AId,
      is_confidential_to_pm: false,
      photos: [],
      idempotency_key: "cmp-alpha-idem-00001",
      complaint_id: nextUuid(),
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, "WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT");

    // Cross-worker detail & photo access denied
    const crossGet = await complaintsRepo.getWorkerComplaint({
      auth_subject: WORKER_2.sub,
      app_user_id: WORKER_2.uid,
      complaint_id: cidAlpha,
    });
    assert.equal(crossGet.ok, false);
    assert.equal(crossGet.code, "WORKER_COMPLAINT_NOT_FOUND");

    // Own photo meta succeeds via TS repository
    const ownPhoto = await complaintsRepo.getWorkerComplaintPhotoMeta({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      complaint_id: cidAlpha,
      photo_id: photosAlpha[0].photo_id,
    });
    assert.equal(ownPhoto.ok, true);
    assert.equal(ownPhoto.data.sha256, photosAlpha[0].sha256);

    // Worker sends reply on OPEN complaint
    const wMsg = await complaintsRepo.addWorkerComplaintMessage({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      complaint_id: cidAlpha,
      body: "Em gui them thong tin ca lam sang 10/12.",
      idempotency_key: "wmsg-alpha-000000001",
    });
    assert.equal(wMsg.ok, true);
    assert.equal(wMsg.data.idempotent_replay, false);
    assert.equal(wMsg.data.message.sender_kind, "WORKER");
    assert.equal(wMsg.data.message.visibility, "PUBLIC");
    assert.match(wMsg.data.message.created_at, ISO_MS_UTC_RE);

    // HR sends 1 PUBLIC reply + 1 INTERNAL_ONLY note
    const pubReply = await complaintsRepo.addBiComplaintMessage({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      complaint_id: cidAlpha,
      body: "HR da tiep nhan va dang kiem tra bang cong ngay 10/12.",
      visibility: "PUBLIC",
      idempotency_key: "smsg-pub-00000000001",
    });
    assert.equal(pubReply.ok, true);
    assert.equal(pubReply.data.message.sender_display_label, `${HR_VIEWER.name} · Nhân sự / Ban Điều hành`);
    assert.equal(pubReply.data.message.sender_phone, "0366 060 116");
    assert.equal(pubReply.data.message.sender_app_user_id, HR_VIEWER.uid);

    const internalNote = await complaintsRepo.addBiComplaintMessage({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      complaint_id: cidAlpha,
      body: "NOI BO: Kiem tra lai camera cong chinh cua xuong A.",
      visibility: "INTERNAL_ONLY",
      idempotency_key: "smsg-int-00000000001",
    });
    assert.equal(internalNote.ok, true);
    assert.equal(internalNote.data.message.visibility, "INTERNAL_ONLY");

    // Worker detail MUST NOT leak INTERNAL_ONLY message or sender_app_user_id
    const workerDetail = await complaintsRepo.getWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      complaint_id: cidAlpha,
    });
    assert.equal(workerDetail.ok, true);
    assert.equal(workerDetail.data.complaint.messages.length, 2, "Only PUBLIC messages visible to worker");
    for (const m of workerDetail.data.complaint.messages) {
      assert.equal(m.visibility, "PUBLIC");
      assert.equal("sender_app_user_id" in m, false, "sender_app_user_id must NEVER leak to worker");
      assert.equal(m.body.includes("NOI BO:"), false);
    }

    // Worker list message_count counts ONLY PUBLIC messages (2, not 3)
    const workerList = await complaintsRepo.listWorkerComplaints({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      status: null,
      limit: 20,
      offset: 0,
    });
    assert.equal(workerList.ok, true);
    const alphaRow = workerList.data.items.find((x) => x.complaint_id === cidAlpha);
    assert.ok(alphaRow, "cidAlpha must exist in worker complaints list");
    assert.equal(alphaRow.message_count, 2);
    assert.equal(alphaRow.photo_count, 2);

    // Resolve complaint -> worker replies are now blocked with WORKER_COMPLAINT_CLOSED
    const resolved = await complaintsRepo.updateBiComplaint({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      complaint_id: cidAlpha,
      expected_version: 1,
      status: "RESOLVED",
      resolution_summary: "Da bu 1 cong ngay 10/12 vao ky luong thang 12.",
      has_resolution_summary: true,
      escalate_to_hr_bod: false,
      idempotency_key: "upd-resolve-alpha-01",
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.data.complaint.status, "RESOLVED");
    assert.equal(resolved.data.complaint.version, 2);
    assert.match(resolved.data.complaint.resolved_at, ISO_MS_UTC_RE);

    // OCC stale expected_version fails with WORKER_COMPLAINT_VERSION_CONFLICT
    const staleUpdate = await complaintsRepo.updateBiComplaint({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      complaint_id: cidAlpha,
      expected_version: 1,
      status: "IN_PROGRESS",
      resolution_summary: null,
      has_resolution_summary: false,
      escalate_to_hr_bod: false,
      idempotency_key: "upd-stale-alpha-0001",
    });
    assert.equal(staleUpdate.ok, false);
    assert.equal(staleUpdate.code, "WORKER_COMPLAINT_VERSION_CONFLICT");

    // Clearing resolution_summary to null works when has_resolution_summary=true
    const cleared = await complaintsRepo.updateBiComplaint({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      complaint_id: cidAlpha,
      expected_version: 2,
      status: null,
      resolution_summary: null,
      has_resolution_summary: true,
      escalate_to_hr_bod: false,
      idempotency_key: "upd-clear-sum-000001",
    });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.data.complaint.resolution_summary, null);
    assert.equal(cleared.data.complaint.version, 3);

    // Worker reply on RESOLVED complaint blocked with WORKER_COMPLAINT_CLOSED
    const closedMsg = await complaintsRepo.addWorkerComplaintMessage({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      complaint_id: cidAlpha,
      body: "Nhan them sau khi da dong.",
      idempotency_key: "wmsg-closed-00000001",
    });
    assert.equal(closedMsg.ok, false);
    assert.equal(closedMsg.code, "WORKER_COMPLAINT_CLOSED");
  });

  it("4. Hard RBAC & PM Isolation: HR_BOD_ONLY completely invisible/42501 to PM + escalation revokes PM immediately", async () => {
    // 4a. Direct DB CHECK constraint refuses PROJECT_MANAGER + PROJECT_AND_HR
    await assert.rejects(
      () =>
        client.query(
          `insert into public.worker_complaints (
             complaint_id, complaint_code, worker_account_id, category, is_confidential_to_pm,
             routing_tier, title, description, idempotency_key, request_fingerprint
           ) values (
             $1::uuid, 'KN-202612-9999', $2::uuid, 'PROJECT_MANAGER', false,
             'PROJECT_AND_HR', 'Vi pham check', 'Thu chen ban ghi vi pham rang buoc routing tier.', 'chk-fail-0000000001', $3
           )`,
          [nextUuid(), WORKER_1.waId, sha256Hex("chk")],
        ),
      /worker_complaints_(?:routing_confidential|pm_category_confidential)_chk/,
    );

    // 4b. Create 4 distinct complaints to test the full RBAC matrix:
    //   C1: PRJ_A, category = PROJECT_MANAGER, client passes is_confidential_to_pm = false -> forced HR_BOD_ONLY!
    const cidPmCat = nextUuid();
    const photoPmId = nextUuid();
    const cPmCat = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "PROJECT_MANAGER",
      title: "Phan anh cach giao ca cua QLDA",
      description: "QLDA du an A giao ca chua cong bang giua cac nhom cong nhan.",
      entry_id: entryW1AId,
      is_confidential_to_pm: false,
      photos: [
        {
          photo_id: photoPmId,
          sort_order: 1,
          storage_bucket: "hrp-docs",
          storage_key: `production/worker-complaints/${WORKER_1.waId}/${cidPmCat}/${photoPmId}.png`,
          mime_type: "image/png",
          size_bytes: 1024,
          sha256: sha256Hex("pm-photo"),
        },
      ],
      idempotency_key: "cmp-pm-cat-000000001",
      complaint_id: cidPmCat,
    });
    assert.equal(cPmCat.ok, true);
    assert.equal(cPmCat.data.complaint.is_confidential_to_pm, true);
    assert.equal(cPmCat.data.complaint.routing_tier, "HR_BOD_ONLY");
    assert.equal(cPmCat.data.complaint.title, `${WORKER_1.name} - Khiếu nại Quản lý dự án`);

    //   C2: PRJ_A, category = WORKPLACE_ENVIRONMENT, client tries is_confidential_to_pm = true -> OVERRIDDEN to PROJECT_AND_HR (#360)
    const cidConfA = nextUuid();
    const cConfA = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "WORKPLACE_ENVIRONMENT",
      title: null,
      description: "Thu gui co is_confidential_to_pm=true tren loai moi truong phai bi override ve PROJECT_AND_HR.",
      entry_id: entryW1AId,
      is_confidential_to_pm: true,
      photos: [],
      idempotency_key: "cmp-conf-a-000000001",
      complaint_id: cidConfA,
    });
    assert.equal(cConfA.ok, true);
    assert.equal(cConfA.data.complaint.is_confidential_to_pm, false, "Non-PM categories cannot force confidential");
    assert.equal(cConfA.data.complaint.routing_tier, "PROJECT_AND_HR");
    assert.equal(cConfA.data.complaint.title, `${WORKER_1.name} - Khiếu nại Môi trường làm việc`);

    //   C3: PRJ_A, category = PAYROLL_ADVANCE, is_confidential_to_pm = false -> PROJECT_AND_HR (visible to PM_A initially)
    const cidNormalA = nextUuid();
    const cNormalA = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "PAYROLL_ADVANCE",
      title: null,
      description: "Cho em hoi lich ung luong du an A trong thang 12.",
      entry_id: entryW1AId,
      is_confidential_to_pm: false,
      photos: [],
      idempotency_key: "cmp-normal-a-0000001",
      complaint_id: cidNormalA,
    });
    assert.equal(cNormalA.ok, true);
    assert.equal(cNormalA.data.complaint.routing_tier, "PROJECT_AND_HR");
    assert.equal(cNormalA.data.complaint.title, `${WORKER_1.name} - Khiếu nại Lương & Ứng lương`);

    //   C4: PRJ_B, PROJECT_AND_HR -> invisible to PM_A, visible to PM_B & HR
    const cidNormalB = nextUuid();
    const cNormalB = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "WORKPLACE_ENVIRONMENT",
      title: null,
      description: "Phan anh lien quan den khu vuc nha xe du an Beta.",
      entry_id: entryW1BId,
      is_confidential_to_pm: false,
      photos: [],
      idempotency_key: "cmp-normal-b-0000001",
      complaint_id: cidNormalB,
    });
    assert.equal(cNormalB.ok, true);

    //   C5: No entry_id (project_id = null), PROJECT_AND_HR -> invisible to PM_A & PM_B, visible to HR
    const cidNoPrj = nextUuid();
    const cNoPrj = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "ATTENDANCE",
      title: null,
      description: "Gop y cham cong chung khong gan voi dot lam viec cu the nao.",
      entry_id: null,
      is_confidential_to_pm: false,
      photos: [],
      idempotency_key: "cmp-no-prj-000000001",
      complaint_id: cidNoPrj,
    });
    assert.equal(cNoPrj.ok, true);

    // 4c. Check access flags via getBiAccess (including can_view_referrals)
    const accHr = await complaintsRepo.getBiAccess({ auth_subject: HR_VIEWER.sub, app_user_id: HR_VIEWER.uid });
    assert.equal(accHr.ok, true);
    assert.equal(accHr.data.can_view, true);
    assert.equal(accHr.data.can_view_hr_bod_only, true);
    assert.equal(accHr.data.can_escalate_to_hr_bod, true);
    assert.equal(accHr.data.can_view_referrals, true);

    const accPmA = await complaintsRepo.getBiAccess({ auth_subject: PM_A.sub, app_user_id: PM_A.uid });
    assert.equal(accPmA.ok, true);
    assert.equal(accPmA.data.can_view, true);
    assert.equal(accPmA.data.can_view_hr_bod_only, false);
    assert.equal(accPmA.data.can_escalate_to_hr_bod, false);
    assert.equal(accPmA.data.can_view_referrals, false);
    assert.deepEqual(accPmA.data.managed_project_ids, [PRJ_A]);

    const accCrm = await complaintsRepo.getBiAccess({ auth_subject: CRM_AGENT.sub, app_user_id: CRM_AGENT.uid });
    assert.equal(accCrm.ok, true);
    assert.equal(accCrm.data.can_view, false);
    assert.equal(accCrm.data.can_view_referrals, true);

    const accPlain = await complaintsRepo.getBiAccess({ auth_subject: PLAIN_STAFF.sub, app_user_id: PLAIN_STAFF.uid });
    assert.equal(accPlain.ok, true);
    assert.equal(accPlain.data.can_view, false);
    assert.equal(accPlain.data.can_view_referrals, false);

    // 4c-bis. Regression: complaint_code >= #10,000 must NOT truncate to 4 digits
    await client.query(`select pg_catalog.setval('public.worker_complaint_code_seq', 9999, true)`);
    const cTenThousand = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_2.sub,
      app_user_id: WORKER_2.uid,
      category: "ATTENDANCE",
      title: null,
      description: "Dam bao so thu tu 10000 sinh ma KN-YYYYMM-10000 khong bi cat.",
      entry_id: entryW2AId,
      is_confidential_to_pm: false,
      photos: [],
      idempotency_key: "cmp-seq-10000-000001",
      complaint_id: nextUuid(),
    });
    assert.equal(cTenThousand.ok, true);
    assert.match(cTenThousand.data.complaint.complaint_code, /^KN-\d{6}-10000$/);

    // 4d. PM_A list MUST hide C1 (PROJECT_MANAGER), C4 (PRJ_B), C5 (null project), and show C2/C3 (PROJECT_AND_HR on PRJ_A)
    const pmAList = await complaintsRepo.listBiComplaints({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      status: null,
      category: null,
      project_id: null,
      routing_tier: null,
      search: null,
      limit: 50,
      offset: 0,
    });
    assert.equal(pmAList.ok, true);
    const pmAIds = pmAList.data.items.map((x) => x.complaint_id);
    assert.equal(pmAIds.includes(cidNormalA), true, "PM_A sees PRJ_A PROJECT_AND_HR");
    assert.equal(pmAIds.includes(cidConfA), true, "PM_A sees non-PM complaint despite client is_confidential_to_pm=true");
    assert.equal(pmAIds.includes(cidPmCat), false, "PM_A MUST NEVER see PROJECT_MANAGER complaint");
    assert.equal(pmAIds.includes(cidNormalB), false, "PM_A MUST NEVER see PRJ_B complaint");
    assert.equal(pmAIds.includes(cidNoPrj), false, "PM_A MUST NEVER see null-project complaint");

    // 4e. PM_A direct detail / update / message / photo on HR_BOD_ONLY complaint -> ALL 42501 WORKER_COMPLAINT_FORBIDDEN!
    for (const op of [
      () => complaintsRepo.getBiComplaint({ auth_subject: PM_A.sub, app_user_id: PM_A.uid, complaint_id: cidPmCat }),
      () =>
        complaintsRepo.updateBiComplaint({
          auth_subject: PM_A.sub,
          app_user_id: PM_A.uid,
          complaint_id: cidPmCat,
          expected_version: 1,
          status: "IN_PROGRESS",
          resolution_summary: null,
          has_resolution_summary: false,
          escalate_to_hr_bod: false,
          idempotency_key: "pm-hack-upd-00000001",
        }),
      () =>
        complaintsRepo.addBiComplaintMessage({
          auth_subject: PM_A.sub,
          app_user_id: PM_A.uid,
          complaint_id: cidPmCat,
          body: "PM co tinh gui tin vao khieu nai mat",
          visibility: "INTERNAL_ONLY",
          idempotency_key: "pm-hack-msg-00000001",
        }),
      () =>
        complaintsRepo.getBiComplaintPhotoMeta({
          auth_subject: PM_A.sub,
          app_user_id: PM_A.uid,
          complaint_id: cidPmCat,
          photo_id: photoPmId,
        }),
    ]) {
      const res = await op();
      assert.equal(res.ok, false);
      assert.equal(res.code, "WORKER_COMPLAINT_FORBIDDEN");
    }

    // 4f. PM_A cannot escalate even their own visible PROJECT_AND_HR complaint
    const pmEsc = await complaintsRepo.updateBiComplaint({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      complaint_id: cidNormalA,
      expected_version: 1,
      status: null,
      resolution_summary: null,
      has_resolution_summary: false,
      escalate_to_hr_bod: true,
      idempotency_key: "pm-esc-forbid-000001",
    });
    assert.equal(pmEsc.ok, false);
    assert.equal(pmEsc.code, "WORKER_COMPLAINT_FORBIDDEN");

    // 4g. PM_A CAN view & reply to cidNormalA before HR escalates it (with real staff name + direct phone!)
    const pmReply = await complaintsRepo.addBiComplaintMessage({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      complaint_id: cidNormalA,
      body: "QLDA da nhan thong tin ung luong.",
      visibility: "PUBLIC",
      idempotency_key: "pm-normal-reply-0001",
    });
    assert.equal(pmReply.ok, true);
    assert.equal(pmReply.data.message.sender_display_label, `${PM_A.name} · Quản lý dự án`);
    assert.equal(pmReply.data.message.sender_role_label, "Quản lý dự án");
    assert.equal(pmReply.data.message.sender_phone, "0911222333");

    // 4h. HR sees ALL complaints including cidPmCat + photo meta, and escalates cidNormalA -> HR_BOD_ONLY
    const hrList = await complaintsRepo.listBiComplaints({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      status: null,
      category: null,
      project_id: null,
      routing_tier: "HR_BOD_ONLY",
      search: null,
      limit: 50,
      offset: 0,
    });
    assert.equal(hrList.ok, true);
    assert.equal(hrList.data.items.some((x) => x.complaint_id === cidPmCat), true);

    const hrPhoto = await complaintsRepo.getBiComplaintPhotoMeta({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      complaint_id: cidPmCat,
      photo_id: photoPmId,
    });
    assert.equal(hrPhoto.ok, true);

    const escalated = await complaintsRepo.updateBiComplaint({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      complaint_id: cidNormalA,
      expected_version: 1,
      status: "IN_PROGRESS",
      resolution_summary: null,
      has_resolution_summary: false,
      escalate_to_hr_bod: true,
      idempotency_key: "hr-escalate-norm-001",
    });
    assert.equal(escalated.ok, true);
    assert.equal(escalated.data.complaint.routing_tier, "HR_BOD_ONLY");
    assert.equal(escalated.data.complaint.is_confidential_to_pm, true);
    assert.match(escalated.data.complaint.escalated_at, ISO_MS_UTC_RE);

    // Immediately after escalation, PM_A loses access to cidNormalA!
    const pmAfterEsc = await complaintsRepo.getBiComplaint({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      complaint_id: cidNormalA,
    });
    assert.equal(pmAfterEsc.ok, false);
    assert.equal(pmAfterEsc.code, "WORKER_COMPLAINT_FORBIDDEN");

    // 4i. Plain staff & CRM agent denied on BI complaints list
    for (const actor of [PLAIN_STAFF, CRM_AGENT]) {
      const denied = await complaintsRepo.listBiComplaints({
        auth_subject: actor.sub,
        app_user_id: actor.uid,
        status: null,
        category: null,
        project_id: null,
        routing_tier: null,
        search: null,
        limit: 20,
        offset: 0,
      });
      assert.equal(denied.ok, false);
      assert.equal(denied.code, "WORKER_COMPLAINT_FORBIDDEN");
    }
  });

  it("5. Job Referrals: Direct Form -> CRM WEB_PORTAL, self/dup guards, progress derivation, Referral Link fail-open & v1 compat", async () => {
    // 5a. Worker 1 loads referrals page -> gets personal referral_code & active_jobs
    const w1RefInit = await referralsRepo.getWorkerReferrals({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      limit: 30,
      offset: 0,
    });
    assert.equal(w1RefInit.ok, true);
    const w1RefCode = w1RefInit.data.referral_code;
    assert.match(w1RefCode, REFERRAL_CODE_RE);
    assert.equal(w1RefInit.data.active_jobs.some((j) => j.brief_id === briefAId && j.public_slug === slugA), true);

    // 5b. Self-referral strictly blocked on DIRECT_FORM
    const selfRef = await referralsRepo.createWorkerReferral({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      candidate_name: "Chinh Toi",
      candidate_phone: "0988000301",
      brief_id: briefAId,
      note: null,
      idempotency_key: "ref-self-00000000001",
    });
    assert.equal(selfRef.ok, false);
    assert.equal(selfRef.code, "WORKER_REFERRAL_SELF_FORBIDDEN");

    // Snapshot finance rows before referral to prove ZERO finance ledger impact
    const { rows: finBefore } = await client.query(`select count(*)::int as cnt from public.vendor_finance_entries`);

    // 5c. Valid DIRECT_FORM referral -> creates worker_job_referrals + CRM contact + CRM care cycle (WEB_PORTAL)
    const createdRef = await referralsRepo.createWorkerReferral({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      candidate_name: "Pham Van Ban",
      candidate_phone: "0912345678",
      brief_id: briefAId,
      note: "Ban cung que muon di lam ca ngay",
      idempotency_key: "ref-direct-000000001",
    });
    assert.equal(createdRef.ok, true);
    assert.equal(createdRef.data.idempotent_replay, false);
    assert.equal(createdRef.data.referral.source_mode, "DIRECT_FORM");
    assert.equal(createdRef.data.referral.candidate_phone_masked, "09****5678");
    assert.equal(createdRef.data.referral.progress_status, "SUBMITTED");
    assert.equal(createdRef.data.referral.project_id, PRJ_A);
    assert.match(createdRef.data.referral.created_at, ISO_MS_UTC_RE);

    const { rows: finAfter } = await client.query(`select count(*)::int as cnt from public.vendor_finance_entries`);
    assert.equal(finAfter[0].cnt, finBefore[0].cnt, "Referrals MUST have ZERO impact on finance ledger");

    // Verify CRM contact, care cycle, and lead source attribution
    const { rows: refDbRows } = await client.query(
      `select r.referral_id, r.crm_contact_id, r.crm_care_cycle_id,
              ls.source_channel, ls.raw_context
         from public.worker_job_referrals r
         join public.crm_care_cycles c on c.care_cycle_id = r.crm_care_cycle_id
         join public.crm_lead_sources ls on ls.care_cycle_id = r.crm_care_cycle_id
        where r.referral_id = $1::uuid`,
      [createdRef.data.referral.referral_id],
    );
    assert.equal(refDbRows.length, 1);
    assert.equal(refDbRows[0].source_channel, "WEB_PORTAL");
    assert.equal(refDbRows[0].raw_context.referral_id, createdRef.data.referral.referral_id);
    assert.equal(refDbRows[0].raw_context.referral_source_mode, "DIRECT_FORM");
    assert.equal(refDbRows[0].raw_context.referred_by_worker_code, "NLD-0000301");

    // 5d. Exact idempotent replay succeeds; conflicting idempotency rejected; 30-day duplicate same worker rejected; different worker allowed
    const replayRef = await referralsRepo.createWorkerReferral({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      candidate_name: "Pham Van Ban",
      candidate_phone: "0912345678",
      brief_id: briefAId,
      note: "Ban cung que muon di lam ca ngay",
      idempotency_key: "ref-direct-000000001",
    });
    assert.equal(replayRef.ok, true);
    assert.equal(replayRef.data.idempotent_replay, true);
    assert.equal(replayRef.data.referral.referral_id, createdRef.data.referral.referral_id);

    const conflictRef = await referralsRepo.createWorkerReferral({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      candidate_name: "Nguoi Khac",
      candidate_phone: "0912345699",
      brief_id: briefAId,
      note: null,
      idempotency_key: "ref-direct-000000001",
    });
    assert.equal(conflictRef.ok, false);
    assert.equal(conflictRef.code, "WORKER_REFERRAL_IDEMPOTENCY_CONFLICT");

    const dupRef = await referralsRepo.createWorkerReferral({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      candidate_name: "Pham Van Ban Lan 2",
      candidate_phone: "0912345678",
      brief_id: null,
      note: null,
      idempotency_key: "ref-direct-dup-00002",
    });
    assert.equal(dupRef.ok, false);
    assert.equal(dupRef.code, "WORKER_REFERRAL_DUPLICATE_ACTIVE");

    const otherWorkerRef = await referralsRepo.createWorkerReferral({
      auth_subject: WORKER_2.sub,
      app_user_id: WORKER_2.uid,
      candidate_name: "Pham Van Ban",
      candidate_phone: "0912345678",
      brief_id: briefAId,
      note: null,
      idempotency_key: "ref-w2-same-phone-01",
    });
    assert.equal(otherWorkerRef.ok, true, "Different worker can refer same phone");

    // 5e. Derived progress_status tracks CRM care cycle stage transitions
    const cycleId = refDbRows[0].crm_care_cycle_id;
    for (const [stage, expectedProgress] of [
      ["CONTACTING", "CONTACTING"],
      ["INTERVIEW_SCHEDULED", "CONTACTING"],
      ["PENDING_INTAKE", "CONTACTING"],
      ["CONVERTED", "HIRED"],
      ["CLOSED_NO_CONVERT", "NOT_ELIGIBLE"],
    ]) {
      await client.query(
        `update public.crm_care_cycles
            set stage = $1,
                queue_state = case when $1 in ('CONVERTED', 'CLOSED_NO_CONVERT') then 'CLOSED' else 'QUEUED' end
          where care_cycle_id = $2::uuid`,
        [stage, cycleId],
      );
      const check = await referralsRepo.getWorkerReferrals({
        auth_subject: WORKER_1.sub,
        app_user_id: WORKER_1.uid,
        limit: 30,
        offset: 0,
      });
      assert.equal(check.ok, true);
      const item = check.data.items.find((i) => i.referral_id === createdRef.data.referral.referral_id);
      assert.equal(item.progress_status, expectedProgress, `CRM stage ${stage} must map to ${expectedProgress}`);
    }

    // 5f. REFERRAL_LINK via recruitment_post_public_portal_apply_v2: valid ref_code creates REFERRAL_LINK + exact 4 keys
    const applyWithRef = await svcRpc(
      client,
      "recruitment_post_public_portal_apply_v2",
      "$1, $2, $3, $4, $5",
      [slugA, "Ung Vien Qua Link", "0933111222", "apply-link-valid-001", w1RefCode],
    );
    const parsedApply = quickApplyResultSchema.parse(applyWithRef);
    assert.deepEqual(Object.keys(applyWithRef).sort(), [
      "application_id",
      "idempotent_replay",
      "status",
      "submitted_at",
    ]);
    assert.equal(parsedApply.status, "ACCEPTED");
    assert.equal(parsedApply.idempotent_replay, false);

    const { rows: linkRefRows } = await client.query(
      `select source_mode, referral_code_used, candidate_phone_masked, application_id::text
         from public.worker_job_referrals
        where application_id = $1::uuid`,
      [parsedApply.application_id],
    );
    assert.equal(linkRefRows.length, 1);
    assert.equal(linkRefRows[0].source_mode, "REFERRAL_LINK");
    assert.equal(linkRefRows[0].referral_code_used, w1RefCode);
    assert.equal(linkRefRows[0].candidate_phone_masked, "09****1222");

    // 5g. Fail-open cases on public apply v2: invalid ref_code, locked worker ref_code, self-referral -> apply succeeds, 0 referral rows created
    const { rows: lockedCodeRows } = await client.query(
      `select referral_code from public.worker_accounts where worker_account_id = $1::uuid`,
      [WORKER_LOCKED.waId],
    );
    const lockedRefCode = lockedCodeRows[0].referral_code;

    for (const [label, phone, idem, refCode] of [
      ["invalid ref_code", "0933111223", "apply-link-bad-00001", "GT-ZZZZZZZZ"],
      ["locked worker account", "0933111224", "apply-link-lock-0001", lockedRefCode],
      ["self-referral via link", "0988000301", "apply-link-self-0001", w1RefCode],
    ]) {
      const res = await svcRpc(
        client,
        "recruitment_post_public_portal_apply_v2",
        "$1, $2, $3, $4, $5",
        [slugA, `FailOpen ${label}`, phone, idem, refCode],
      );
      quickApplyResultSchema.parse(res);
      assert.equal(res.status, "ACCEPTED", `${label} must still succeed`);
      const { rows: noRef } = await client.query(
        `select count(*)::int as cnt from public.worker_job_referrals where application_id = $1::uuid`,
        [res.application_id],
      );
      assert.equal(noRef[0].cnt, 0, `${label} must fail-open without creating referral row`);
    }

    // 5h. Legacy 4-argument recruitment_post_public_portal_apply_v1 still works identically
    const v1Res = await svcRpc(
      client,
      "recruitment_post_public_portal_apply_v1",
      "$1, $2, $3, $4",
      [slugA, "Ung Vien Legacy V1", "0933111225", "apply-v1-compat-0001"],
    );
    quickApplyResultSchema.parse(v1Res);
    assert.equal(v1Res.status, "ACCEPTED");

    // 5i. BI referrals RBAC: HR & CRM_AGENT can read; PM_A & PLAIN_STAFF denied (42501 WORKER_REFERRAL_FORBIDDEN)
    for (const allowedActor of [HR_VIEWER, CRM_AGENT]) {
      const biRefs = await referralsRepo.listBiReferrals({
        auth_subject: allowedActor.sub,
        app_user_id: allowedActor.uid,
        status: null,
        source_mode: null,
        project_id: null,
        search: null,
        limit: 50,
        offset: 0,
      });
      assert.equal(biRefs.ok, true);
      assert.equal(biRefs.data.total >= 3, true);
      assert.equal(biRefs.data.items.some((r) => r.source_mode === "REFERRAL_LINK"), true);
      assert.equal(biRefs.data.items.some((r) => r.source_mode === "DIRECT_FORM"), true);
    }

    for (const deniedActor of [PM_A, PLAIN_STAFF]) {
      const denied = await referralsRepo.listBiReferrals({
        auth_subject: deniedActor.sub,
        app_user_id: deniedActor.uid,
        status: null,
        source_mode: null,
        project_id: null,
        search: null,
        limit: 20,
        offset: 0,
      });
      assert.equal(denied.ok, false);
      assert.equal(denied.code, "WORKER_REFERRAL_FORBIDDEN");
    }

    // 5j. Lightweight limit=0 fast path returns referral_code without scanning referrals or active_jobs
    const fastPath = await referralsRepo.getWorkerReferrals({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      limit: 0,
      offset: 0,
    });
    assert.equal(fastPath.ok, true);
    assert.equal(fastPath.data.referral_code, w1RefCode);
    assert.equal(fastPath.data.limit, 0);
    assert.equal(fastPath.data.total, 0);
    assert.deepEqual(fastPath.data.items, []);
    assert.deepEqual(fastPath.data.active_jobs, []);

    const badZeroOffset = await referralsRepo.getWorkerReferrals({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      limit: 0,
      offset: 1,
    });
    assert.equal(badZeroOffset.ok, false);
    assert.equal(badZeroOffset.code, "WORKER_REFERRAL_INVALID_INPUT");

    // 5k. Idempotent replay succeeds even after referenced job brief is closed (WITHDRAWN)
    await svcRpc(
      client,
      "recruitment_post_withdraw",
      "$1::uuid, $2::uuid, $3::uuid, $4::integer, $5",
      [PM_A.sub, PM_A.uid, briefAId, 1, nextUuid()],
    );
    const replayAfterClose = await referralsRepo.createWorkerReferral({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      candidate_name: "Pham Van Ban",
      candidate_phone: "0912345678",
      brief_id: briefAId,
      note: "Ban cung que muon di lam ca ngay",
      idempotency_key: "ref-direct-000000001",
    });
    assert.equal(replayAfterClose.ok, true);
    assert.equal(replayAfterClose.data.idempotent_replay, true);
    assert.equal(replayAfterClose.data.referral.referral_id, createdRef.data.referral.referral_id);
    assert.ok(replayAfterClose.data.referral.job_title, "Replay still returns preserved job_title");

    // New referral targeting the now-WITHDRAWN brief is still rejected
    const newOnClosedBrief = await referralsRepo.createWorkerReferral({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      candidate_name: "Ung Vien Moi",
      candidate_phone: "0912999888",
      brief_id: briefAId,
      note: null,
      idempotency_key: "ref-closed-brief-001",
    });
    assert.equal(newOnClosedBrief.ok, false);
    assert.equal(newOnClosedBrief.code, "WORKER_REFERRAL_INVALID_INPUT");
  });

  it("6. Complaints V2 Governance (#361): PM phones, HR/BoD hotline privacy, BoD Appeal isolation, Quality Verdict RBAC & Analytics", async () => {
    // 6a. Worker creates a PROJECT_AND_HR complaint on PRJ_A (1 active PM -> auto-populates target_pm_app_user_id)
    const cidV2 = nextUuid();
    const createdV2 = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "ATTENDANCE",
      title: null,
      description: "Thieu cong tang ca toi thu 6 o Du an Alpha, mong kiem tra giup.",
      entry_id: entryW1AId,
      is_confidential_to_pm: false,
      photos: [],
      idempotency_key: "cmp-v2-gov-000000001",
      complaint_id: cidV2,
    });
    assert.equal(createdV2.ok, true);
    assert.equal(createdV2.data.complaint.hotline_phone, "0366 060 116");
    assert.equal(createdV2.data.complaint.hotline_tel, "0366060116");
    assert.equal(createdV2.data.complaint.can_appeal, false);
    assert.equal(createdV2.data.complaint.appeal_count, 0);
    assert.equal(createdV2.data.complaint.project_managers?.length, 1);
    assert.equal(createdV2.data.complaint.project_managers?.[0]?.display_name, PM_A.name);
    assert.equal(createdV2.data.complaint.project_managers?.[0]?.phone, "0911222333");
    assert.equal(createdV2.data.complaint.assigned_handler, null);

    // Confidential PROJECT_MANAGER complaint MUST return project_managers = [] on Worker audience!
    const cidConfV2 = nextUuid();
    const createdConfV2 = await complaintsRepo.createWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      category: "PROJECT_MANAGER",
      title: null,
      description: "Phan anh rieng ve QLDA Du an Alpha de Ban Dieu hanh xem xet.",
      entry_id: entryW1AId,
      is_confidential_to_pm: true,
      photos: [],
      idempotency_key: "cmp-v2-pmconf-000001",
      complaint_id: cidConfV2,
    });
    assert.equal(createdConfV2.ok, true);
    assert.deepEqual(createdConfV2.data.complaint.project_managers, [], "HR_BOD_ONLY must NEVER expose project_managers to worker");
    assert.equal(createdConfV2.data.complaint.hotline_phone, "0366 060 116");

    // HR posts PUBLIC reply on cidConfV2 -> auto-assigns HR_VIEWER AND exposes official hotline 0366 060 116 (NEVER HR personal phone 0999888777!)
    const hrPubReply = await complaintsRepo.addBiComplaintMessage({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      complaint_id: cidConfV2,
      body: "Phong Nhan su da tiep nhan phan anh bao mat cua ban.",
      visibility: "PUBLIC",
      idempotency_key: "hr-v2-pub-reply-0001",
    });
    assert.equal(hrPubReply.ok, true);
    assert.equal(hrPubReply.data.message.sender_display_label, `${HR_VIEWER.name} · Nhân sự / Ban Điều hành`);
    assert.equal(hrPubReply.data.message.sender_phone, "0366 060 116", "HR/BoD personal phone MUST NEVER leak");

    const workerConfDetail = await complaintsRepo.getWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      complaint_id: cidConfV2,
    });
    assert.equal(workerConfDetail.ok, true);
    assert.equal(workerConfDetail.data.complaint.assigned_handler?.display_name, HR_VIEWER.name);
    assert.equal(workerConfDetail.data.complaint.assigned_handler?.phone, "0366 060 116");
    assert.equal(
      JSON.stringify(workerConfDetail.data.complaint).includes("0999888777"),
      false,
      "HR personal phone must NEVER appear anywhere in worker detail payload",
    );

    // 6b. On cidV2: HR sees auto-populated target_pm_app_user_id; PM sees target_pm & quality_verdict masked to null
    const hrV2Detail = await complaintsRepo.getBiComplaint({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      complaint_id: cidV2,
    });
    assert.equal(hrV2Detail.ok, true);
    assert.equal(hrV2Detail.data.complaint.target_pm_app_user_id, PM_A.uid);
    assert.equal(hrV2Detail.data.complaint.can_set_quality_verdict, true);
    assert.equal(hrV2Detail.data.complaint.can_reassign, true);

    const pmV2Detail = await complaintsRepo.getBiComplaint({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      complaint_id: cidV2,
    });
    assert.equal(pmV2Detail.ok, true);
    assert.equal(pmV2Detail.data.complaint.target_pm_app_user_id, null, "PM must not see target_pm");
    assert.equal(pmV2Detail.data.complaint.quality_verdict, null, "PM must not see quality_verdict");
    assert.equal(pmV2Detail.data.complaint.can_set_quality_verdict, false);
    assert.equal(pmV2Detail.data.complaint.can_reassign, false);
    assert.equal(pmV2Detail.data.complaint.can_claim, true);

    // 6c. PM blocked (42501 WORKER_COMPLAINT_FORBIDDEN) on quality_verdict, target_pm, reassign, quality filter, and analytics!
    const pmSetVerdict = await complaintsRepo.updateBiComplaint({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      complaint_id: cidV2,
      expected_version: 1,
      status: null,
      resolution_summary: null,
      has_resolution_summary: false,
      escalate_to_hr_bod: false,
      has_quality_verdict: true,
      quality_verdict: "UNFOUNDED",
      idempotency_key: "pm-verdict-forbid-01",
    });
    assert.equal(pmSetVerdict.ok, false);
    assert.equal(pmSetVerdict.code, "WORKER_COMPLAINT_FORBIDDEN");

    const pmReassign = await complaintsRepo.updateBiComplaint({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      complaint_id: cidV2,
      expected_version: 1,
      status: null,
      resolution_summary: null,
      has_resolution_summary: false,
      escalate_to_hr_bod: false,
      has_assigned_app_user_id: true,
      assigned_app_user_id: HR_VIEWER.uid,
      idempotency_key: "pm-reassign-forbid01",
    });
    assert.equal(pmReassign.ok, false);
    assert.equal(pmReassign.code, "WORKER_COMPLAINT_FORBIDDEN");

    const pmFilterVerdict = await complaintsRepo.listBiComplaints({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      status: null,
      category: null,
      project_id: null,
      routing_tier: null,
      search: null,
      quality_verdict: "VALID",
      limit: 20,
      offset: 0,
    });
    assert.equal(pmFilterVerdict.ok, false);
    assert.equal(pmFilterVerdict.code, "WORKER_COMPLAINT_FORBIDDEN");

    const pmAnalytics = await complaintsRepo.getBiComplaintsAnalytics({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      from_date: null,
      to_date: null,
    });
    assert.equal(pmAnalytics.ok, false);
    assert.equal(pmAnalytics.code, "WORKER_COMPLAINT_FORBIDDEN");

    // 6d. Worker cannot appeal while still OPEN -> WORKER_COMPLAINT_APPEAL_NOT_ALLOWED
    const earlyAppeal = await complaintsRepo.appealWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      complaint_id: cidV2,
      reason: "Chua dong ma thu khang cao som len Ban Giam doc.",
      idempotency_key: "appeal-early-fail-01",
    });
    assert.equal(earlyAppeal.ok, false);
    assert.equal(earlyAppeal.code, "WORKER_COMPLAINT_APPEAL_NOT_ALLOWED");

    // 6e. PM_A claims self & resolves cidV2 -> closed_by_role_kind = 'PM', assigned = PM_A
    const pmClaim = await complaintsRepo.updateBiComplaint({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      complaint_id: cidV2,
      expected_version: 1,
      status: "IN_PROGRESS",
      resolution_summary: null,
      has_resolution_summary: false,
      escalate_to_hr_bod: false,
      claim_self: true,
      idempotency_key: "pm-claim-self-v2-001",
    });
    assert.equal(pmClaim.ok, true);
    assert.equal(pmClaim.data.complaint.assigned_app_user_id, PM_A.uid);

    const pmClose = await complaintsRepo.updateBiComplaint({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      complaint_id: cidV2,
      expected_version: 2,
      status: "RESOLVED",
      resolution_summary: "Da giai thich cong tang ca cho NLD.",
      has_resolution_summary: true,
      escalate_to_hr_bod: false,
      idempotency_key: "pm-close-v2-00000001",
    });
    assert.equal(pmClose.ok, true);
    assert.equal(pmClose.data.complaint.closed_by_role_kind, "PM");
    assert.equal(pmClose.data.complaint.can_appeal, true);

    // 6f. Worker appeals closed cidV2 -> becomes HR_BOD_ONLY, IN_PROGRESS, clears PM assignee, hides from PM_A!
    const appealed = await complaintsRepo.appealWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      complaint_id: cidV2,
      reason: "Toi van chua nhan du tien tang ca thu 6, de nghi Ban Giam doc kiem tra lai.",
      idempotency_key: "appeal-v2-valid-0001",
    });
    assert.equal(appealed.ok, true);
    assert.equal(appealed.data.idempotent_replay, false);
    assert.equal(appealed.data.complaint.is_confidential_to_pm, true);
    assert.equal(appealed.data.complaint.routing_tier, "HR_BOD_ONLY");
    assert.equal(appealed.data.complaint.status, "IN_PROGRESS");
    assert.equal(appealed.data.complaint.appeal_count, 1);
    assert.equal(appealed.data.complaint.can_appeal, false);
    assert.equal(appealed.data.complaint.assigned_handler, null, "PM assignee must be cleared on BoD appeal");
    assert.deepEqual(appealed.data.complaint.project_managers, [], "Appealed ticket hides QLDA list from worker view");
    assert.match(appealed.data.complaint.appealed_at ?? "", ISO_MS_UTC_RE);
    assert.equal(
      appealed.data.complaint.messages.some((m) =>
        m.body.startsWith("[Kháng cáo lên Ban Giám đốc] Toi van chua nhan du tien tang ca"),
      ),
      true,
    );

    // Idempotent replay succeeds; conflicting payload fails with IDEMPOTENCY_CONFLICT
    const appealReplay = await complaintsRepo.appealWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      complaint_id: cidV2,
      reason: "Toi van chua nhan du tien tang ca thu 6, de nghi Ban Giam doc kiem tra lai.",
      idempotency_key: "appeal-v2-valid-0001",
    });
    assert.equal(appealReplay.ok, true);
    assert.equal(appealReplay.data.idempotent_replay, true);

    const appealConflict = await complaintsRepo.appealWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      complaint_id: cidV2,
      reason: "Ly do khang cao hoan toan khac de kiem tra conflict.",
      idempotency_key: "appeal-v2-valid-0001",
    });
    assert.equal(appealConflict.ok, false);
    assert.equal(appealConflict.code, "WORKER_COMPLAINT_IDEMPOTENCY_CONFLICT");

    // Immediately after appeal, PM_A is completely locked out (42501 + absent from list)!
    const pmAfterAppeal = await complaintsRepo.getBiComplaint({
      auth_subject: PM_A.sub,
      app_user_id: PM_A.uid,
      complaint_id: cidV2,
    });
    assert.equal(pmAfterAppeal.ok, false);
    assert.equal(pmAfterAppeal.code, "WORKER_COMPLAINT_FORBIDDEN");

    // 6g. HR/BoD reassigns cidV2 to HR_VIEWER, sets quality_verdict = 'VALID' + note, and closes -> 2nd appeal blocked!
    const hrResolveV2 = await complaintsRepo.updateBiComplaint({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      complaint_id: cidV2,
      expected_version: appealed.data.complaint.version,
      status: "RESOLVED",
      resolution_summary: "Ban Dieu hanh da xac minh va bo sung du cong tang ca.",
      has_resolution_summary: true,
      escalate_to_hr_bod: false,
      has_assigned_app_user_id: true,
      assigned_app_user_id: HR_VIEWER.uid,
      has_quality_verdict: true,
      quality_verdict: "VALID",
      has_quality_verdict_note: true,
      quality_verdict_note: "Bang cham cong goc xac nhan NLD phan anh dung.",
      has_target_pm_app_user_id: true,
      target_pm_app_user_id: PM_A.uid,
      idempotency_key: "hr-resolve-v2-000001",
    });
    assert.equal(hrResolveV2.ok, true);
    assert.equal(hrResolveV2.data.complaint.quality_verdict, "VALID");
    assert.equal(hrResolveV2.data.complaint.quality_verdict_by_app_user_id, HR_VIEWER.uid);
    assert.equal(hrResolveV2.data.complaint.closed_by_role_kind, "HR_BOD");
    assert.equal(hrResolveV2.data.complaint.can_appeal, false);

    // 2nd appeal after BoD closes -> WORKER_COMPLAINT_APPEAL_NOT_ALLOWED!
    const secondAppeal = await complaintsRepo.appealWorkerComplaint({
      auth_subject: WORKER_1.sub,
      app_user_id: WORKER_1.uid,
      complaint_id: cidV2,
      reason: "Thu khang cao lan thu hai phai bi chan hoan toan.",
      idempotency_key: "appeal-v2-second-002",
    });
    assert.equal(secondAppeal.ok, false);
    assert.equal(secondAppeal.code, "WORKER_COMPLAINT_APPEAL_NOT_ALLOWED");

    // 6h. HR filters listBiComplaints by appealed_only=true, assignee=mine, quality_verdict=VALID
    const hrAppealedList = await complaintsRepo.listBiComplaints({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      status: null,
      category: null,
      project_id: null,
      routing_tier: null,
      search: null,
      assignee: "mine",
      appealed_only: true,
      quality_verdict: "VALID",
      limit: 20,
      offset: 0,
    });
    assert.equal(hrAppealedList.ok, true);
    assert.equal(hrAppealedList.data.items.some((x) => x.complaint_id === cidV2), true);
    assert.equal((hrAppealedList.data.counts.appealed ?? 0) >= 1, true);
    assert.equal(Array.isArray(hrAppealedList.data.assignable_staff), true);
    assert.equal(
      hrAppealedList.data.assignable_staff?.some((s) => s.app_user_id === HR_VIEWER.uid && s.is_hr_bod),
      true,
    );

    // 6i. HR/BoD Multi-Dimensional Analytics RPC returns accurate matrix, PM scorecard & worker quality!
    const analytics = await complaintsRepo.getBiComplaintsAnalytics({
      auth_subject: HR_VIEWER.sub,
      app_user_id: HR_VIEWER.uid,
      from_date: null,
      to_date: null,
    });
    assert.equal(analytics.ok, true);
    assert.equal(analytics.data.summary.appealed >= 1, true);
    assert.equal(analytics.data.summary.verdict_valid >= 1, true);
    assert.equal(analytics.data.summary.valid_rate_pct, 100);

    const alphaRow = analytics.data.project_matrix.find((r) => r.project_id === PRJ_A);
    assert.ok(alphaRow, "PRJ_A must appear in project_matrix");
    assert.equal(alphaRow.appealed >= 1, true);
    assert.equal(alphaRow.project_manager >= 2, true);
    assert.equal(alphaRow.verdict_valid >= 1, true);

    const pmARow = analytics.data.pm_scorecard.find((r) => r.pm_app_user_id === PM_A.uid);
    assert.ok(pmARow, "PM_A must appear in pm_scorecard");
    assert.equal(pmARow.pm_phone, "0911222333");
    assert.equal(pmARow.direct_pm_complaints >= 2, true);
    assert.equal(pmARow.appealed_complaints >= 1, true);
    assert.equal(pmARow.verdict_valid >= 1, true);

    const w1Row = analytics.data.worker_quality.find((r) => r.worker_account_id === WORKER_1.waId);
    assert.ok(w1Row, "WORKER_1 must appear in worker_quality");
    assert.equal(w1Row.appealed >= 1, true);
    assert.equal(w1Row.verdict_valid >= 1, true);
    assert.match(w1Row.last_complaint_at, ISO_MS_UTC_RE);
  });
});
