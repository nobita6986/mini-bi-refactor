/**
 * CRM V1 Phase 4 (Priority Auto-Assign, Priority Reclaim, Anti-Self-Reclaim,
 * Weighted Soft Auto-Dispatch, BoD 0-PII Dispatch Weights & Pre-Send Idempotency Peek)
 * — Real PostgreSQL 18 Integration, Statistical & Concurrency Suite.
 *
 * Pure ESM (`node --test`). Covers:
 *   1. (a) Policy settings 5 new columns + OCC + revision snapshot + zero PGRST203 overload;
 *          FORCE RLS, 0 policies, 0 grants & service_role 42501 on crm_agent_dispatch_weights
 *          & crm_assignment_events (plus append-only immutability on crm_assignment_events).
 *   2. (b) Flow 2A OFF trigger: auto-assign to HRP original recruiter (PRIORITY_OFFBOARDING_RECRUITER, X1 days);
 *          fail-open no-op / QUEUED fallback on missing phone, Vendor recruiter, DNC contact,
 *          excluded leave-reason keywords (`sa thải`/`kỷ luật`), and worker still ON another project.
 *   3. (c) Flow 2B Web Quick-Apply: 1 PM direct assign (PRIORITY_WEB_PROJECT_PM, X2 days);
 *          >= 2 PMs creator-is-PM -> creator; >= 2 PMs Admin creator -> weighted-load tiebreak;
 *          0 CRM PMs -> QUEUED (or weighted auto-dispatch when enabled); existing protected ASSIGNED
 *          cycle preserved with `has_new_inbound_touch = true`.
 *   4. (d) Cross-project recruitment invariant: PM of Project A works lead -> worker enters & confirms
 *          on Project B within X2 days -> CONVERTED cleanly & IMMUNE from priority reclaim (including
 *          WAITING_ENTRY Tier-1 handoff to Project B past priority_reclaim_due_at).
 *   5. (e) Priority reclaim & early release: expired `priority_reclaim_due_at <= now()` reclaimed via
 *          `crm_reclaim_expired_priority_cycles_internal_v1` & `RECLAIM_EXPIRED` onto SAME `care_cycle_id`
 *          preserving 100% contact attempts, chat messages, tags & appointments; anti-self-reclaim
 *          (`PT403 CRM_SELF_RECLAIM_FORBIDDEN`) on queue & inbox while Manager explicit ASSIGN succeeds;
 *          voluntary `RELEASE_TO_QUEUE` (reason >= 3 chars, history preserved, post-release weighted dispatch);
 *          webhook expired-protection requeue clears `priority_reclaim_due_at` cleanly (0 `23514`).
 *   6. (f) BoD 0-PII Dispatch Weights RBAC (`CRM_BOD_VIEWER`/`CRM_ADMIN` GET+POST, `CRM_MANAGER` GET
 *          read-only & PT403 POST, `CRM_AGENT` PT403 both) + 100-lead weighted dispatch statistical test
 *          (Agent A weight 1.50 vs Agent B 1.00 -> Agent A gets 52..68 leads) + strict `max_open_assigned`
 *          cap + `previous_assigned_app_user_id` exclusion.
 *   7. (g) Real PG18 multi-connection concurrency race across `AUTO_DISPATCH_WEIGHTED`, `CLAIM`,
 *          `RECLAIM_EXPIRED` and `crm_reclaim_expired_priority_cycles_internal_v1`: 0 deadlocks (`40P01`),
 *          0 `23505`, 0 double-assigned cycles.
 *   8. (h) `crm_peek_idempotency_v1`: `{ found: false }` before send, `{ found: true, request_hash,
 *          response_payload }` after `crm_record_outbound_message_v1` (both canonical & RPC alias),
 *          actor isolation, RBAC & operation allowlist.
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
  auth: "c4000000-0000-4000-8000-000000000001",
  app: "c4000000-0000-4000-8000-000000000002",
  email: "owner.crmp4@hrpartner.vn",
  name: "CRM Phase4 Owner",
};

let seq = 1;
const nextUuid = () => `c4100000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "crmp4") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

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

async function connect(port, database = "postgres", appName = "crm_p4_test") {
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

async function rpcOn(client, fn, args, casts) {
  const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
  await client.query("begin");
  try {
    await client.query("set local statement_timeout = '20s'");
    await client.query("set local role service_role");
    const { rows } = await client.query(`select public.${fn}(${placeholders}) as res`, args);
    await client.query("commit");
    return rows[0]?.res;
  } catch (err) {
    await client.query("rollback").catch(() => {});
    throw err;
  }
}

async function expectRpcError(client, fn, args, casts, expectedCode, msgPattern) {
  await assert.rejects(
    () => rpcOn(client, fn, args, casts),
    (err) => {
      assert.equal(err?.code, expectedCode, `expected ${expectedCode} from ${fn}, got ${err?.code}: ${err?.message}`);
      if (msgPattern) {
        assert.match(String(err?.message ?? ""), msgPattern);
      }
      return true;
    },
  );
}

const CASTS = {
  getPolicy: ["uuid", "uuid"],
  updatePolicy18: [
    "uuid", "uuid", "integer", "integer", "integer", "integer", "integer",
    "integer", "integer", "text[]", "boolean", "text", "text",
    "boolean", "integer", "boolean", "integer", "boolean",
  ],
  listWeights: ["uuid", "uuid"],
  upsertWeight: ["uuid", "uuid", "uuid", "numeric", "boolean", "integer", "text", "integer", "text"],
  upsertWeightV2: ["uuid", "uuid", "uuid", "numeric", "boolean", "integer", "text", "integer", "text", "boolean"],
  updatePolicy22: [
    "uuid", "uuid", "integer", "integer", "integer", "integer", "integer",
    "integer", "integer", "text[]", "boolean", "text", "text",
    "boolean", "integer", "boolean", "integer", "boolean",
    "boolean", "integer", "integer", "boolean",
  ],
  reclaimInternal: ["integer"],
  peekIdempotency: ["uuid", "uuid", "text", "text"],
  assignClaim: ["uuid", "uuid", "text", "uuid[]", "uuid", "integer", "text", "text"],
  assignClaimV2: ["uuid", "uuid", "text", "uuid[]", "uuid", "integer", "text", "text", "text"],
  listConvs: ["uuid", "uuid", "text", "text", "uuid", "boolean", "text", "integer", "integer"],
  assignConv: ["uuid", "uuid", "text", "uuid", "uuid", "text", "text"],
  createManual: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text",
  ],
  ingestExternal: [
    "text", "text", "text", "text", "text", "text", "uuid", "uuid",
    "text", "text", "integer", "text", "text", "jsonb",
  ],
  listCyclesV1: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "boolean", "boolean", "boolean", "integer", "integer",
  ],
  listCyclesV2: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "boolean", "boolean", "boolean", "integer", "integer", "uuid[]", "text",
  ],
  listCyclesV3: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "boolean", "boolean", "boolean", "integer", "integer", "uuid[]", "text", "text",
  ],
  cycleDetail: ["uuid", "uuid", "uuid"],
  todayWorkspace: ["uuid", "uuid"],
  recordAttempt: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text", "boolean",
    "text", "timestamptz", "text", "text", "text", "boolean", "text", "text",
  ],
  upsertAppt: [
    "uuid", "uuid", "uuid", "uuid", "integer", "text", "text", "timestamptz",
    "text", "uuid", "text", "text", "text",
  ],
  listTags: ["uuid", "uuid", "boolean"],
  setCycleTags: ["uuid", "uuid", "uuid[]", "uuid[]", "text", "text"],
  convertTier1Cccd: [
    "uuid", "uuid", "uuid", "text", "text", "date", "text", "text",
    "text", "text", "text", "text",
  ],
  upsertChannel: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text",
    "text", "text", "timestamptz", "timestamptz", "text", "text", "boolean", "text",
  ],
  ingestWebhook: [
    "text", "text", "text", "text", "text", "text", "text", "jsonb",
    "text", "text", "text", "text", "text", "timestamptz",
  ],
  recordOutbound: [
    "uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text", "text",
    "text", "text", "jsonb", "text", "text", "text",
  ],
  getThread: ["uuid", "uuid", "uuid", "uuid", "uuid", "integer"],
  publicApply: ["text", "text", "text", "text"],
  upsertCampaign: [
    "uuid", "uuid", "uuid", "integer", "text", "text",
    "text", "text", "uuid", "uuid", "boolean", "text",
  ],
  enqueueOffboarding: ["uuid", "uuid", "uuid[]", "boolean", "text", "uuid", "uuid", "text"],
  listOffboardingV2: [
    "uuid", "uuid", "integer", "integer", "text[]", "text", "uuid", "text", "integer", "integer", "text",
  ],
  createPost: ["uuid", "uuid", "jsonb", "text"],
  createGroup: [
    "uuid", "uuid", "text", "text", "text", "uuid", "uuid",
    "text[]", "jsonb", "text", "uuid", "text",
  ],
  assignGroup: ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
  createWorker: [
    "text", "text", "text", "text", "date", "text", "text", "text",
    "date", "text", "uuid", "uuid", "text", "uuid", "text",
  ],
};

function makeBriefPayload(projectId, parkId, customerName) {
  return {
    project_id: projectId,
    industrial_park_id: parkId,
    general: {
      customer_name: customerName,
      investment_origin: "Nhật Bản",
      manufacturing_industry: "Điện tử",
      job_description: "Lắp ráp linh kiện điện tử",
      environment_types: ["CLEAN_ROOM"],
      work_postures: ["SITTING"],
      shift_pattern: "TWO_SHIFTS",
      shift_details: "Ca ngày 08h-20h / Ca đêm 20h-08h",
      manager_name: "PM Phase4",
      manager_phone: "0911222334",
      labor_type_keys: ["CHINH_THUC"],
      supply_schedule_text: "Đón cổng lúc 07h30",
      expected_headcount: 100,
    },
    candidate: {
      age_min: 18,
      age_max: 42,
      gender_requirement: "ANY",
      education_requirement: "SECONDARY",
      experience_required: false,
      experience_details: null,
      accept_former_customer_workers: true,
      entry_assessment_text: null,
      other_requirements_text: null,
    },
    compensation: {
      base_salary_vnd: "6800000",
      base_salary_conditions: "Đủ 26 công",
      attendance_bonus_vnd: "500000",
      attendance_bonus_conditions: "Không nghỉ phép",
      living_allowance_vnd: "800000",
      living_allowance_conditions: "Nhà ở + đi lại",
      seniority_allowance_vnd: null,
      seniority_allowance_conditions: null,
      eyesight_allowance_vnd: null,
      eyesight_allowance_conditions: null,
      other_allowance_text: null,
      average_income_min_vnd: "9500000",
      average_income_max_vnd: "13000000",
      salary_payment_schedule: "Ngày 10 hàng tháng",
      salary_advance_available: true,
      salary_advance_amount_vnd: "2000000",
      salary_advance_schedule: "Ứng ngày 25",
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
      ppe_details: "Áo phòng sạch",
      other_benefits: "Hỗ trợ KTX",
    },
    documents: {
      require_original_cccd_and_copy: true,
      require_certified_resume: false,
      require_health_certificate_within_6_months: true,
      require_photo_3x4: true,
      require_degree_or_certificate: false,
      require_social_insurance_book: false,
      require_other_documents: false,
      other_documents_text: null,
    },
  };
}

describe("CRM V1 Phase 4 — Real PG18 Priority Auto-Assign, Reclaim, Weighted Dispatch, BoD Weights & Peek", () => {
  let tmpDir;
  let pgData;
  let pgLog;
  let port;
  let pgCtl;
  let started = false;
  let db;
  const clients = [];

  let todayVn;
  let deptByKey = {};
  let parkId;
  let provinceId;
  let teamId;
  let sysVendorTeamId;

  let agentGroupId;
  let managerGroupId;
  let adminGroupId;
  let bodGroupId;

  let recHrpId;
  let recVendorId;
  let recPm1Id;
  let recPm2Id;
  let recPmNoCrmId;

  let slug1Pm;
  let slug2PmCreatorPm;
  let slug2PmCreatorAdmin;
  let slug0Pm;
  let zaloChannelId;
  const ZALO_EXT_ID = "oa_hrp_p4_001";
  const ZALO_APP_ID = "zalo_app_p4_bi";

  const actors = {};
  const knownApplicantPii = new Set();

  async function seedUser(prefix, displayName, { enabled = true, withPerson = true, deptKey = "MARKETING" } = {}) {
    const auth = nextUuid();
    const app = nextUuid();
    const email = `${prefix}.${seq}@hrpartner.vn`;
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
      [app, auth, displayName, enabled],
    );
    let personId = null;
    if (withPerson) {
      personId = nextUuid();
      const empCode = `HRP${String(9800 + seq).padStart(4, "0")}`;
      await db.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
         values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await db.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed CRM Phase 4 actor person link')`,
        [app, personId],
      );
      const deptId = deptByKey[deptKey] ?? deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
      if (deptId) {
        await db.query(
          `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
           values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'Seed CRM Phase 4 dept membership')`,
          [personId, deptId],
        );
      }
    }
    return { auth, app, email, displayName, personId };
  }

  async function createCrmGroup(code, name, roleCode, members = []) {
    const idem = nextUuid();
    const mktDeptId = deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
    const created = await rpcOn(
      db,
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth, OWNER.app, code, name, "CRM Phase 4 test group",
        mktDeptId, null, [], JSON.stringify([{ module_code: "crm", role_code: roleCode }]),
        "Create CRM P4 group", idem, sha256(`grp:${code}:${idem}`),
      ],
      CASTS.createGroup,
    );
    const groupId = created.group?.group_id ?? created.group_id;
    assert.ok(groupId);
    for (const member of members) {
      await assignUserToGroup(member, groupId);
    }
    return groupId;
  }

  async function assignUserToGroup(member, groupId) {
    const { rows: [u] } = await db.query(
      "select version from public.direct_entry_app_users where app_user_id = $1::uuid",
      [member.app],
    );
    const aIdem = nextUuid();
    await rpcOn(
      db,
      "direct_entry_authz_assign_group_member_admin",
      [OWNER.auth, OWNER.app, member.app, groupId, u.version, "Assign CRM P4 role", aIdem, sha256(`mem:${member.app}:${groupId}:${aIdem}`)],
      CASTS.assignGroup,
    );
  }

  async function seedHrpRecruiter(displayName, linkedActor = null) {
    const recId = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, $2, true)",
      [recId, displayName],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
      [recId],
    );
    await db.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
      [recId, teamId],
    );
    if (linkedActor) {
      await db.query(
        "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
        [linkedActor.app, recId],
      );
    }
    return recId;
  }

  async function createPublishedBrief(creatorActor, projectId, customerName) {
    const res = await rpcOn(
      db,
      "recruitment_post_create",
      [creatorActor.auth, creatorActor.app, JSON.stringify(makeBriefPayload(projectId, parkId, customerName)), nextUuid()],
      CASTS.createPost,
    );
    const briefId = res.post.brief_id;
    const { rows: [alias] } = await db.query(
      "select alias_slug from public.recruitment_project_brief_slug_aliases where brief_id = $1::uuid and is_canonical = true",
      [briefId],
    );
    assert.ok(alias?.alias_slug);
    return { briefId, slug: alias.alias_slug };
  }

  async function addDaysVn(baseIsoDate, offsetDays) {
    const { rows: [r] } = await db.query(
      "select ($1::date + $2::integer)::text as d",
      [baseIsoDate, offsetDays],
    );
    return r.d;
  }

  async function createWorkerProfile({ displayName, phone, cccd }) {
    const res = await rpcOn(
      db,
      "worker_identity_create_profile_guarded",
      ["VERIFIED", displayName, cccd, "CCCD_12", "1994-05-10", "MALE", phone, "Bắc Ninh", null, null, null, OWNER.app, "INTAKE_CREATE", null, null],
      CASTS.createWorker,
    );
    if (displayName) knownApplicantPii.add(displayName);
    if (phone) knownApplicantPii.add(phone);
    if (cccd) knownApplicantPii.add(cccd);
    return { workerId: res.worker_id, workerCode: res.worker_code, cccd };
  }

  async function createSubmittedEntry({
    projectId,
    displayName,
    phone = null,
    cccd = null,
    workerId = null,
    firstWorkDate = todayVn,
    recruiterId = recHrpId,
    providerType = "hrp",
    vendorId = null,
    collaboratorId = null,
    entryTeamId = teamId,
    statusEvents = [],
    disableOffboardingAutoTrigger = false,
  }) {
    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(900000 + seq++).padStart(6, "0")}`;
    const details = {
      display_name: displayName,
      date_of_birth: { state: "unknown" },
      national_id: cccd ? { state: "provided", value: cccd } : { state: "unknown" },
      address: { state: "unknown" },
      phone: phone ? { state: "provided", value: phone } : { state: "unknown" },
    };

    await db.query("begin");
    try {
      await db.query("insert into public.direct_entry_candidates (candidate_id) values ($1::uuid)", [candId]);
      await db.query(
        "insert into public.direct_entry_submissions (submission_id, created_by_user_id, state) values ($1::uuid, $2::uuid, 'DRAFT')",
        [subId, OWNER.app],
      );
      await db.query(
        `insert into public.direct_entries (
           entry_id, submission_id, candidate_id, created_by_user_id, project_id,
           first_work_date, employee_code, worker_details, recruiter_id, team_id,
           provider_type, vendor_id, collaborator_id, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
           $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
           $11, $12, $13, 'TEMPORARY', $14::uuid,
           'CONFIRMED', now(), false
         )`,
        [
          entryId, subId, candId, OWNER.app, projectId,
          firstWorkDate, empCode, JSON.stringify(details), recruiterId, entryTeamId,
          providerType, providerType === "vendor" ? vendorId : null,
          providerType === "hrp" ? collaboratorId : null, workerId,
        ],
      );
      await db.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid",
        [subId],
      );
      const suppressOffTrg =
        disableOffboardingAutoTrigger && statusEvents.some((ev) => ev.status === "OFF");
      if (suppressOffTrg) {
        await db.query(
          "alter table public.direct_entry_employment_status_events disable trigger crm_direct_entry_employment_status_offboarding_trg",
        );
      }
      try {
        let evVer = 1;
        for (const ev of statusEvents) {
          const reasonId = nextUuid();
          await db.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, $3)",
            [reasonId, OWNER.app, ev.reason ?? "CRM P4 status event"],
          );
          await db.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id
             ) values ($1::uuid, $2, $3::date, $4::date, $5, $6, $7::uuid, $8::uuid)`,
            [
              entryId,
              ev.status,
              ev.effectiveDate,
              ev.status === "OFF" ? (ev.leaveDate ?? ev.effectiveDate) : null,
              ev.status === "OFF" ? (ev.leaveReason ?? "Nghỉ việc cá nhân") : null,
              evVer++,
              OWNER.app,
              reasonId,
            ],
          );
        }
      } finally {
        if (suppressOffTrg) {
          await db.query(
            "alter table public.direct_entry_employment_status_events enable trigger crm_direct_entry_employment_status_offboarding_trg",
          );
        }
      }
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    if (displayName) knownApplicantPii.add(displayName);
    if (phone) knownApplicantPii.add(phone);
    if (cccd) knownApplicantPii.add(cccd);
    return { entryId, subId, empCode };
  }

  async function updatePolicy(actor, overrides = {}) {
    const cur = (await rpcOn(db, "crm_get_policy_and_presets_v1", [actor.auth, actor.app], CASTS.getPolicy)).policy;
    return rpcOn(
      db,
      "crm_update_policy_settings_v1",
      [
        actor.auth,
        actor.app,
        overrides.expected_version ?? cur.version,
        overrides.lead_protection_window_days ?? cur.lead_protection_window_days,
        overrides.appointment_protection_grace_days ?? cur.appointment_protection_grace_days,
        overrides.handoff_auto_match_days ?? cur.handoff_auto_match_days,
        overrides.unworked_reclaim_hours ?? cur.unworked_reclaim_hours,
        overrides.default_offboarding_cooldown_days ?? cur.default_offboarding_cooldown_days,
        overrides.recare_cooldown_after_closed_cycle_days ?? cur.recare_cooldown_after_closed_cycle_days,
        overrides.excluded_leave_reason_keywords ?? cur.excluded_leave_reason_keywords,
        overrides.allow_agent_self_claim_queue ?? cur.allow_agent_self_claim_queue,
        overrides.reason ?? "Phase 4 policy update",
        overrides.idempotency_key ?? nextIdem("pol"),
        overrides.auto_assign_offboarding_to_recruiter ?? cur.auto_assign_offboarding_to_recruiter,
        overrides.recruiter_offboarding_priority_days ?? cur.recruiter_offboarding_priority_days,
        overrides.auto_assign_web_lead_to_pm ?? cur.auto_assign_web_lead_to_pm,
        overrides.web_lead_pm_priority_days ?? cur.web_lead_pm_priority_days,
        overrides.auto_weighted_dispatch_enabled ?? cur.auto_weighted_dispatch_enabled,
      ],
      CASTS.updatePolicy18,
    );
  }

  async function setDispatchPool(_actor, enabledConfigsByUserId) {
    // Migration #352: Telesale opt-in (is_telesale) is managed via v2 by Admin/Manager.
    const adminActor = actors.crmAdmin;
    const list = await rpcOn(db, "crm_list_dispatch_weights_v1", [adminActor.auth, adminActor.app], CASTS.listWeights);
    for (const item of list.items) {
      const cfg = enabledConfigsByUserId.get(item.app_user_id);
      if (cfg) {
        await rpcOn(
          db,
          "crm_upsert_dispatch_weight_v2",
          [
            adminActor.auth, adminActor.app, item.app_user_id,
            cfg.weight, true, cfg.maxOpen ?? null, cfg.note ?? "Active pool",
            item.version, nextIdem("w_on"), true,
          ],
          CASTS.upsertWeightV2,
        );
      } else if (item.is_telesale || item.version > 0) {
        await rpcOn(
          db,
          "crm_upsert_dispatch_weight_v2",
          [
            adminActor.auth, adminActor.app, item.app_user_id,
            item.allocation_weight, false, item.max_open_assigned, "Paused for isolated test",
            item.version, nextIdem("w_off"), false,
          ],
          CASTS.upsertWeightV2,
        );
      }
    }
  }

  async function setAutoAssignAdsToTelesale(enabled) {
    const cur = (await rpcOn(db, "crm_get_policy_and_presets_v1", [actors.crmAdmin.auth, actors.crmAdmin.app], CASTS.getPolicy)).policy;
    await rpcOn(
      db,
      "crm_update_policy_settings_v3",
      [
        actors.crmAdmin.auth, actors.crmAdmin.app, cur.version,
        cur.lead_protection_window_days, cur.appointment_protection_grace_days,
        cur.handoff_auto_match_days, cur.unworked_reclaim_hours,
        cur.default_offboarding_cooldown_days, cur.recare_cooldown_after_closed_cycle_days,
        cur.excluded_leave_reason_keywords, cur.allow_agent_self_claim_queue,
        `Toggle auto_assign_ads_lead_to_telesale=${enabled}`, nextIdem("ads_tls_tgl"),
        cur.auto_assign_offboarding_to_recruiter, cur.recruiter_offboarding_priority_days,
        cur.auto_assign_web_lead_to_pm, cur.web_lead_pm_priority_days,
        cur.auto_weighted_dispatch_enabled,
        cur.auto_assign_vendor_offboarding_to_pm, cur.vendor_offboarding_pm_priority_days,
        cur.vendor_offboarding_pm_daily_cap, enabled,
      ],
      CASTS.updatePolicy22,
    );
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "crm-v1-phase4-pg18-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
    runBin(
      pgCtl,
      [
        "-D", pgData, "-l", pgLog,
        "-o", `-F -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c listen_addresses=127.0.0.1 -c deadlock_timeout=100ms`,
        "start",
      ],
      { ignoreOutput: true },
    );
    started = true;

    db = await connect(port, "postgres", "crm_p4_setup");
    clients.push(db);
    await db.query("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
    await db.query(
      "create schema if not exists auth;" +
        " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmp4pg18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount >= 316, `expected >= 316 migrations, got ${applyRes.appliedCount}`);

    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [OWNER.app, OWNER.auth, OWNER.name],
    );
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed CRM Phase 4 full admin'
         from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
      [OWNER.app],
    );

    const { rows: [dRow] } = await db.query("select public.direct_entry_authorization_date()::text as today");
    todayVn = dRow.today;

    const { rows: depts } = await db.query(
      "select department_id::text, system_key from public.organization_departments where system_key is not null",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    const { rows: parkRows } = await db.query(
      "select industrial_park_id::text, province_id::text from public.industrial_parks where active = true limit 1",
    );
    if (parkRows[0]) {
      parkId = parkRows[0].industrial_park_id;
      provinceId = parkRows[0].province_id;
    } else {
      provinceId = nextUuid();
      parkId = nextUuid();
      await db.query(
        "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'CRMP4_PROV', 'Bắc Ninh')",
        [provinceId],
      );
      await db.query(
        "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'CRMP4_PARK', $2::uuid, 'KCN Quế Võ IV', true)",
        [parkId, provinceId],
      );
    }

    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, active)
       values ('PROJ_P4_A', 'Dự án Phase4 A', true),
              ('PROJ_P4_B', 'Dự án Phase4 B (Chéo)', true),
              ('PROJ_P4_1PM', 'Dự án 1 QLDA', true),
              ('PROJ_P4_2PM', 'Dự án 2 QLDA', true),
              ('PROJ_P4_0PM', 'Dự án 0 QLDA CRM', true)`,
    );
    await db.query(
      `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
       values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
       on conflict (labor_type_key) do update set active = true`,
    );

    teamId = nextUuid();
    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'CRMP4_TEAM', 'Đội Tuyển dụng CRM P4', true)",
      [teamId],
    );
    const { rows: [svt] } = await db.query("select public.direct_entry_system_vendor_team_id()::text as team_id");
    sysVendorTeamId = svt.team_id;

    await db.query(
      "insert into public.vendors (vendor_id, display_name, active, version) values ('p4_vnd', 'NCC Phase 4', true, 1)",
    );

    // Seed actors
    actors.hrpRecruiter = await seedUser("p4.rec", "NVTD Gốc HRP", { deptKey: "RECRUITMENT" });
    actors.pm1 = await seedUser("p4.pm1", "QLDA Một", { deptKey: "RECRUITMENT" });
    actors.pm2 = await seedUser("p4.pm2", "QLDA Hai", { deptKey: "RECRUITMENT" });
    actors.pmNoCrm = await seedUser("p4.pmnocrm", "QLDA Không CRM", { deptKey: "RECRUITMENT" });
    actors.agent1 = await seedUser("p4.agent1", "MKT Agent Một");
    actors.agent2 = await seedUser("p4.agent2", "MKT Agent Hai");
    actors.manager = await seedUser("p4.manager", "MKT Manager");
    actors.crmAdmin = await seedUser("p4.admin", "CRM Admin");
    actors.bod = await seedUser("p4.bod", "BoD Viewer", { withPerson: false });

    agentGroupId = await createCrmGroup("P4_AGENT_GRP", "CRM P4 Agents", "CRM_AGENT", [
      actors.hrpRecruiter, actors.pm1, actors.pm2, actors.agent1, actors.agent2,
    ]);
    managerGroupId = await createCrmGroup("P4_MGR_GRP", "CRM P4 Managers", "CRM_MANAGER", [actors.manager]);
    adminGroupId = await createCrmGroup("P4_ADMIN_GRP", "CRM P4 Admins", "CRM_ADMIN", [actors.crmAdmin]);
    bodGroupId = await createCrmGroup("P4_BOD_GRP", "CRM P4 BoD", "CRM_BOD_VIEWER", [actors.bod]);
    assert.ok(agentGroupId && managerGroupId && adminGroupId && bodGroupId);

    // Seed recruiters & project manager assignments
    recHrpId = await seedHrpRecruiter("NVTD Gốc HRP", actors.hrpRecruiter);
    recPm1Id = await seedHrpRecruiter("QLDA Một", actors.pm1);
    recPm2Id = await seedHrpRecruiter("QLDA Hai", actors.pm2);
    recPmNoCrmId = await seedHrpRecruiter("QLDA Không CRM", actors.pmNoCrm);

    recVendorId = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'CTV Vendor P4', true)",
      [recVendorId],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', 'p4_vnd', '2020-01-01', true)",
      [recVendorId],
    );

    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PROJ_P4_1PM', $1::uuid, '2026-01-01', true),
              ('PROJ_P4_2PM', $1::uuid, '2026-01-01', true),
              ('PROJ_P4_2PM', $2::uuid, '2026-01-01', true),
              ('PROJ_P4_0PM', $3::uuid, '2026-01-01', true)`,
      [recPm1Id, recPm2Id, recPmNoCrmId],
    );

    // Create published recruitment briefs for Flow 2B tests
    slug1Pm = (await createPublishedBrief(actors.pm1, "PROJ_P4_1PM", "Khách hàng 1 PM")).slug;
    slug2PmCreatorPm = (await createPublishedBrief(actors.pm2, "PROJ_P4_2PM", "Khách hàng 2 PM (PM2 tạo)")).slug;
    // Publish a brief on PROJ_P4_2PM authored by OWNER (Admin), then revoke OWNER's temporary PM row so creator is Admin (non-PM) while PM1 & PM2 are active PMs
    const recOwnerTmpId = await seedHrpRecruiter("Owner Brief Author", OWNER);
    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PROJ_P4_2PM', $1::uuid, '2026-01-01', true)`,
      [recOwnerTmpId],
    );
    slug2PmCreatorAdmin = (await createPublishedBrief(OWNER, "PROJ_P4_2PM", "Khách hàng 2 PM (Admin tạo)")).slug;
    await db.query(
      `update public.direct_entry_project_manager_assignments
          set is_current = false, valid_to = '2026-01-02', revoked_at = now()
        where project_id = 'PROJ_P4_2PM' and manager_recruiter_id = $1::uuid`,
      [recOwnerTmpId],
    );
    slug0Pm = (await createPublishedBrief(actors.pmNoCrm, "PROJ_P4_0PM", "Khách hàng 0 PM CRM")).slug;

    // Seed 1 Zalo OA channel for inbox / anti-self-reclaim / peek tests
    const ch = await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.crmAdmin.auth, actors.crmAdmin.app, null, null,
        "ZALO_OA", ZALO_EXT_ID, "Zalo OA Phase 4", ZALO_APP_ID, null,
        "v1:c4_cipher_access:tag", "v1:c4_cipher_refresh:tag",
        new Date(Date.now() + 24 * 3600_000).toISOString(),
        new Date(Date.now() + 90 * 24 * 3600_000).toISOString(),
        "zns_tpl_p4", "https://zalo.me/hrpartner", true, nextIdem("ch_p4"),
      ],
      CASTS.upsertChannel,
    );
    zaloChannelId = ch.channel_account.channel_account_id;
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { windowsHide: true, stdio: "ignore" });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. (a) Policy 5 new columns + OCC + revision snapshot + zero PGRST203 overload + FORCE RLS & 0 grants on new tables", async () => {
    // Zero PGRST203 overload on crm_update_policy_settings_v1
    const { rows: polOverloads } = await db.query(
      `select p.oid::pg_catalog.regprocedure::text as sig, p.pronargs
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'crm_update_policy_settings_v1'`,
    );
    assert.equal(polOverloads.length, 1, "exact 1 crm_update_policy_settings_v1 signature (zero PGRST203 overload)");
    assert.equal(polOverloads[0].pronargs, 18);

    // FORCE RLS, 0 policies, 0 grants & service_role direct SELECT 42501 on crm_agent_dispatch_weights & crm_assignment_events
    const newTables = ["crm_agent_dispatch_weights", "crm_assignment_events"];
    const { rows: tblRows } = await db.query(
      `select c.relname, c.relrowsecurity, c.relforcerowsecurity,
              (select count(*)::int from pg_catalog.pg_policy p where p.polrelid = c.oid) as policy_count,
              pg_catalog.has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as pub_priv,
              pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_priv,
              pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as auth_priv,
              pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as svc_priv
         from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = any($1::text[])
        order by c.relname`,
      [newTables],
    );
    assert.deepEqual(tblRows.map((r) => r.relname), newTables);
    for (const r of tblRows) {
      assert.equal(r.relrowsecurity, true, `${r.relname} RLS enabled`);
      assert.equal(r.relforcerowsecurity, true, `${r.relname} FORCE RLS enabled`);
      assert.equal(r.policy_count, 0, `${r.relname} has 0 policies`);
      assert.equal(r.pub_priv, false);
      assert.equal(r.anon_priv, false);
      assert.equal(r.auth_priv, false);
      assert.equal(r.svc_priv, false);
    }
    for (const tbl of newTables) {
      await db.query("begin; set local role service_role");
      try {
        await assert.rejects(
          db.query(`select count(*) from public.${tbl}`),
          (err) => err?.code === "42501",
          `service_role direct SELECT on ${tbl} must fail 42501`,
        );
      } finally {
        await db.query("rollback");
      }
    }

    // Default 5 new policy columns
    const initial = await rpcOn(db, "crm_get_policy_and_presets_v1", [actors.crmAdmin.auth, actors.crmAdmin.app], CASTS.getPolicy);
    assert.equal(initial.policy.version, 1);
    assert.equal(initial.policy.auto_assign_offboarding_to_recruiter, true);
    assert.equal(initial.policy.recruiter_offboarding_priority_days, 3);
    assert.equal(initial.policy.auto_assign_web_lead_to_pm, true);
    assert.equal(initial.policy.web_lead_pm_priority_days, 3);
    assert.equal(initial.policy.auto_weighted_dispatch_enabled, false);

    // Validation bounds (0 / 91 -> PT400)
    await expectRpcError(
      db,
      "crm_update_policy_settings_v1",
      [
        actors.crmAdmin.auth, actors.crmAdmin.app, 1, 30, 7, 7, 24, 14, 30, ["sa thải"], true, "bad x1", nextIdem("badx1"),
        true, 0, true, 3, false,
      ],
      CASTS.updatePolicy18,
      "PT400",
    );
    await expectRpcError(
      db,
      "crm_update_policy_settings_v1",
      [
        actors.crmAdmin.auth, actors.crmAdmin.app, 1, 30, 7, 7, 24, 14, 30, ["sa thải"], true, "bad x2", nextIdem("badx2"),
        true, 7, true, 91, false,
      ],
      CASTS.updatePolicy18,
      "PT400",
    );

    // Valid OCC update + idempotency replay + stale OCC PT409 + revision snapshot check
    const polIdem = nextIdem("pol_upd");
    const updated = await updatePolicy(actors.crmAdmin, {
      expected_version: 1,
      recruiter_offboarding_priority_days: 10,
      web_lead_pm_priority_days: 5,
      auto_weighted_dispatch_enabled: true,
      reason: "Cập nhật Phase 4 X1=10 X2=5",
      idempotency_key: polIdem,
    });
    assert.equal(updated.policy.version, 2);
    assert.equal(updated.policy.recruiter_offboarding_priority_days, 10);
    assert.equal(updated.policy.web_lead_pm_priority_days, 5);
    assert.equal(updated.policy.auto_weighted_dispatch_enabled, true);

    const replayed = await updatePolicy(actors.crmAdmin, {
      expected_version: 1,
      recruiter_offboarding_priority_days: 10,
      web_lead_pm_priority_days: 5,
      auto_weighted_dispatch_enabled: true,
      reason: "Cập nhật Phase 4 X1=10 X2=5",
      idempotency_key: polIdem,
    });
    assert.equal(replayed.policy.version, 2);

    await expectRpcError(
      db,
      "crm_update_policy_settings_v1",
      [
        actors.crmAdmin.auth, actors.crmAdmin.app, 1, 30, 7, 7, 24, 14, 30, ["sa thải"], true, "stale", nextIdem("pol_stale"),
        true, 7, true, 3, false,
      ],
      CASTS.updatePolicy18,
      "PT409",
      /VERSION_CONFLICT/,
    );

    const { rows: [rev] } = await db.query(
      "select before_snapshot, after_snapshot from public.crm_policy_revisions where version = 2",
    );
    assert.equal(rev.before_snapshot.recruiter_offboarding_priority_days, 3);
    assert.equal(rev.before_snapshot.web_lead_pm_priority_days, 3);
    assert.equal(rev.before_snapshot.auto_weighted_dispatch_enabled, false);
    assert.equal(rev.after_snapshot.recruiter_offboarding_priority_days, 10);
    assert.equal(rev.after_snapshot.web_lead_pm_priority_days, 5);
    assert.equal(rev.after_snapshot.auto_weighted_dispatch_enabled, true);

    // Set explicit X1=7, X2=3, auto_weighted_dispatch_enabled=false for downstream Phase 4 scenario assertions
    const restored = await updatePolicy(actors.crmAdmin, {
      expected_version: 2,
      recruiter_offboarding_priority_days: 7,
      web_lead_pm_priority_days: 3,
      auto_weighted_dispatch_enabled: false,
      reason: "Khôi phục mặc định cho bộ test Phase 4",
    });
    assert.equal(restored.policy.version, 3);
  });

  it("2. (b) Flow 2A OFF trigger: HRP original recruiter priority (X1 days) & fail-open no-op / QUEUED fallback cases", async () => {
    const work30Ago = await addDaysVn(todayVn, -30);
    const off1Ago = await addDaysVn(todayVn, -1);

    // 2.1 Happy path: HRP original recruiter with CRM access -> PRIORITY_OFFBOARDING_RECRUITER + X1=7 days
    const wHrp = await createWorkerProfile({ displayName: "Nguyễn Nghỉ Việc Gốc", phone: "0971000001", cccd: "079200040001" });
    await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Nguyễn Nghỉ Việc Gốc",
      phone: "0971000001",
      cccd: wHrp.cccd,
      workerId: wHrp.workerId,
      firstWorkDate: work30Ago,
      recruiterId: recHrpId,
      statusEvents: [
        { status: "ON", effectiveDate: work30Ago },
        { status: "OFF", effectiveDate: off1Ago, leaveReason: "Về quê có việc gia đình" },
      ],
    });

    const { rows: hrpCycles } = await db.query(
      `select c.care_cycle_id::text, c.queue_state, c.assigned_app_user_id::text, c.assignment_origin,
              c.priority_reclaim_due_at, c.latest_source_channel,
              extract(epoch from (c.priority_reclaim_due_at - c.assigned_at)) / 86400.0 as priority_days
         from public.crm_care_cycles c
         join public.crm_contacts ct on ct.contact_id = c.contact_id
        where ct.worker_id = $1::uuid`,
      [wHrp.workerId],
    );
    assert.equal(hrpCycles.length, 1);
    assert.equal(hrpCycles[0].queue_state, "ASSIGNED");
    assert.equal(hrpCycles[0].assigned_app_user_id, actors.hrpRecruiter.app);
    assert.equal(hrpCycles[0].assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
    assert.equal(hrpCycles[0].latest_source_channel, "OFFBOARDING");
    assert.ok(Math.abs(Number(hrpCycles[0].priority_days) - 7) < 0.05, `expected ~7d X1 priority, got ${hrpCycles[0].priority_days}`);

    // Append-only crm_assignment_events recorded PRIORITY_AUTO_ASSIGN & blocks UPDATE/DELETE
    const { rows: [evRow] } = await db.query(
      `select assignment_event_id::text, event_kind, to_app_user_id::text, reason
         from public.crm_assignment_events
        where care_cycle_id = $1::uuid`,
      [hrpCycles[0].care_cycle_id],
    );
    assert.equal(evRow.event_kind, "PRIORITY_AUTO_ASSIGN");
    assert.equal(evRow.to_app_user_id, actors.hrpRecruiter.app);
    await assert.rejects(
      db.query("update public.crm_assignment_events set reason = 'tamper' where assignment_event_id = $1::uuid", [evRow.assignment_event_id]),
      /append-only/i,
    );
    await assert.rejects(
      db.query("delete from public.crm_assignment_events where assignment_event_id = $1::uuid", [evRow.assignment_event_id]),
      /append-only/i,
    );

    // Detail & v2 list expose new Phase 4 priority fields
    const hrpDetail = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.hrpRecruiter.auth, actors.hrpRecruiter.app, hrpCycles[0].care_cycle_id],
      CASTS.cycleDetail,
    );
    assert.equal(hrpDetail.cycle.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
    assert.ok(hrpDetail.cycle.priority_reclaim_due_at);
    assert.equal(hrpDetail.cycle.previous_assigned_app_user_id, null);
    assert.equal(hrpDetail.cycle.reclaimed_to_pool_count, 0);

    // 2.2 Missing phone -> Unified Pool: lands directly in Kho Lead chung (QUEUED, NEW, unassigned, NO X1 priority)
    const eNoPhone = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Trần Không Số ĐT",
      phone: null,
      cccd: "079200040002",
      firstWorkDate: work30Ago,
      recruiterId: recHrpId,
      statusEvents: [
        { status: "ON", effectiveDate: work30Ago },
        { status: "OFF", effectiveDate: off1Ago, leaveReason: "Xin nghỉ cá nhân" },
      ],
    });
    const { rows: noPhoneCycles } = await db.query(
      `select c.queue_state, c.stage, c.assigned_app_user_id, c.priority_reclaim_due_at,
              c.archived_to_stop_care, c.offboarding_last_project_id, c.offboarding_leave_reason
         from public.crm_lead_sources ls
         join public.crm_care_cycles c on c.care_cycle_id = ls.care_cycle_id
        where ls.offboarding_entry_id = $1::uuid`,
      [eNoPhone.entryId],
    );
    assert.equal(noPhoneCycles.length, 1, "missing-phone OFF must route into Kho Lead chung");
    assert.equal(noPhoneCycles[0].queue_state, "QUEUED");
    assert.equal(noPhoneCycles[0].stage, "NEW");
    assert.equal(noPhoneCycles[0].assigned_app_user_id, null);
    assert.equal(noPhoneCycles[0].priority_reclaim_due_at, null);
    assert.equal(noPhoneCycles[0].archived_to_stop_care, false);
    assert.equal(noPhoneCycles[0].offboarding_last_project_id, "PROJ_P4_A");
    assert.equal(noPhoneCycles[0].offboarding_leave_reason, "Xin nghỉ cá nhân");

    // 2.3 Vendor/CTV recruiter -> falls back to QUEUED (never priority-assigned to external/unlinked vendor)
    const wVend = await createWorkerProfile({ displayName: "Phạm Nguồn Vendor", phone: "0971000003", cccd: "079200040003" });
    await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Phạm Nguồn Vendor",
      phone: "0971000003",
      cccd: wVend.cccd,
      workerId: wVend.workerId,
      firstWorkDate: work30Ago,
      recruiterId: recVendorId,
      providerType: "vendor",
      vendorId: "p4_vnd",
      entryTeamId: sysVendorTeamId,
      statusEvents: [
        { status: "ON", effectiveDate: work30Ago },
        { status: "OFF", effectiveDate: off1Ago, leaveReason: "Hết hợp đồng thời vụ" },
      ],
    });
    const { rows: vendCycles } = await db.query(
      `select c.queue_state, c.assigned_app_user_id, c.assignment_origin, c.priority_reclaim_due_at
         from public.crm_care_cycles c
         join public.crm_contacts ct on ct.contact_id = c.contact_id
        where ct.worker_id = $1::uuid`,
      [wVend.workerId],
    );
    assert.equal(vendCycles.length, 1);
    assert.equal(vendCycles[0].queue_state, "QUEUED");
    assert.equal(vendCycles[0].assigned_app_user_id, null);
    assert.equal(vendCycles[0].assignment_origin, null);
    assert.equal(vendCycles[0].priority_reclaim_due_at, null);

    // 2.4 DNC contact -> fail-open no-op
    const dncManual = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Lê Đã Từ Chối DNC", "0971000004", "MANUAL", null, "PROJ_P4_A", parkId, provinceId, null, null, null, null, true, false, nextIdem("dnc_p4")],
      CASTS.createManual,
    );
    knownApplicantPii.add("Lê Đã Từ Chối DNC");
    knownApplicantPii.add("0971000004");
    await expectRpcError(
      db,
      "crm_record_contact_attempt_v1",
      [actors.agent1.auth, actors.agent1.app, dncManual.care_cycle_id, 1, "CALL", "OUTBOUND", "CONNECTED_DO_NOT_CONTACT", true, "Khách yêu cầu không liên hệ", null, null, "DO_NOT_CONTACT", null, true, "DNC", nextIdem("dnc_att_deny")],
      CASTS.recordAttempt,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [actors.manager.auth, actors.manager.app, dncManual.care_cycle_id, 1, "CALL", "OUTBOUND", "CONNECTED_DO_NOT_CONTACT", true, "Khách yêu cầu không liên hệ", null, null, "DO_NOT_CONTACT", null, true, "DNC", nextIdem("dnc_att")],
      CASTS.recordAttempt,
    );
    const wDnc = await createWorkerProfile({ displayName: "Lê Đã Từ Chối DNC", phone: "0971000004", cccd: "079200040004" });
    const eDnc = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Lê Đã Từ Chối DNC",
      phone: "0971000004",
      cccd: wDnc.cccd,
      workerId: wDnc.workerId,
      firstWorkDate: work30Ago,
      recruiterId: recHrpId,
      statusEvents: [
        { status: "ON", effectiveDate: work30Ago },
        { status: "OFF", effectiveDate: off1Ago, leaveReason: "Xin nghỉ cá nhân" },
      ],
    });
    const { rows: [dncOpen] } = await db.query(
      "select count(*)::int as n from public.crm_lead_sources where offboarding_entry_id = $1::uuid",
      [eDnc.entryId],
    );
    assert.equal(dncOpen.n, 0, "DNC contact OFF must fail open as no-op");

    // 2.5 Default excluded_leave_reason_keywords is now empty [] (Migration #396):
    // offboarding workers with "sa thải"/"kỷ luật" text are NOT auto-excluded under default policy and route to original recruiter X1 priority.
    for (const [idx, reason] of [[5, "Bị SA THẢI do vi phạm nội quy"], [6, "Vi phạm Kỷ Luật lao động"]]) {
      const phone = `097100000${idx}`;
      const cccd = `07920004000${idx}`;
      const wKw = await createWorkerProfile({ displayName: `Vũ Loại Trừ ${idx}`, phone, cccd });
      const eKw = await createSubmittedEntry({
        projectId: "PROJ_P4_A",
        displayName: `Vũ Loại Trừ ${idx}`,
        phone,
        cccd,
        workerId: wKw.workerId,
        firstWorkDate: work30Ago,
        recruiterId: recHrpId,
        statusEvents: [
          { status: "ON", effectiveDate: work30Ago },
          { status: "OFF", effectiveDate: off1Ago, leaveReason: reason },
        ],
      });
      const { rows: kwCycles } = await db.query(
        `select c.queue_state, c.stage, c.archived_to_stop_care, c.assignment_origin,
                c.assigned_app_user_id::text, ct.do_not_contact
           from public.crm_lead_sources ls
           join public.crm_care_cycles c on c.care_cycle_id = ls.care_cycle_id
           join public.crm_contacts ct on ct.contact_id = c.contact_id
          where ls.offboarding_entry_id = $1::uuid`,
        [eKw.entryId],
      );
      assert.equal(kwCycles.length, 1, `default policy must create active X1 cycle for "${reason}"`);
      assert.equal(kwCycles[0].queue_state, "ASSIGNED");
      assert.equal(kwCycles[0].assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
      assert.equal(kwCycles[0].assigned_app_user_id, actors.hrpRecruiter.app);
      assert.equal(kwCycles[0].archived_to_stop_care, false);
      assert.equal(kwCycles[0].do_not_contact, false);
    }

    // 2.6 Worker still ON another project -> fail-open no-op
    const wStillOn = await createWorkerProfile({ displayName: "Đỗ Đang Làm Dự Án Khác", phone: "0971000007", cccd: "079200040007" });
    await createSubmittedEntry({
      projectId: "PROJ_P4_B",
      displayName: "Đỗ Đang Làm Dự Án Khác",
      phone: "0971000007",
      cccd: wStillOn.cccd,
      workerId: wStillOn.workerId,
      firstWorkDate: work30Ago,
      recruiterId: recHrpId,
      statusEvents: [{ status: "ON", effectiveDate: work30Ago }],
    });
    const eStillOnOff = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Đỗ Đang Làm Dự Án Khác",
      phone: "0971000007",
      cccd: wStillOn.cccd,
      workerId: wStillOn.workerId,
      firstWorkDate: work30Ago,
      recruiterId: recHrpId,
      statusEvents: [
        { status: "ON", effectiveDate: work30Ago },
        { status: "OFF", effectiveDate: off1Ago, leaveReason: "Chuyển sang dự án khác" },
      ],
    });
    const { rows: [stillOnCnt] } = await db.query(
      "select count(*)::int as n from public.crm_lead_sources where offboarding_entry_id = $1::uuid",
      [eStillOnOff.entryId],
    );
    assert.equal(stillOnCnt.n, 0, "worker still ON another project must fail open as no-op");
  });

  it("3. (c) Flow 2B Web Quick-Apply: 1 PM, >=2 PMs creator vs weighted Admin tiebreak, 0 CRM PMs, and protected ASSIGNED preservation", async () => {
    const queryCycleByPhone = async (phone) => {
      const { rows: [row] } = await db.query(
        `select c.care_cycle_id::text, c.queue_state, c.assigned_app_user_id::text, c.assignment_origin,
                c.priority_reclaim_due_at, c.has_new_inbound_touch,
                extract(epoch from (c.priority_reclaim_due_at - c.assigned_at)) / 86400.0 as priority_days
           from public.crm_care_cycles c
           join public.crm_contact_phones cp on cp.contact_id = c.contact_id and cp.active = true
          where cp.phone_normalized = $1
            and c.queue_state in ('QUEUED', 'ASSIGNED')`,
        [phone],
      );
      return row;
    };

    // 3.1 1 PM project (PROJ_P4_1PM) -> direct assign to pm1 (PRIORITY_WEB_PROJECT_PM, X2=3 days)
    knownApplicantPii.add("0972000001");
    knownApplicantPii.add("Hoàng Web Một PM");
    const app1 = await rpcOn(
      db,
      "recruitment_post_public_portal_apply_v1",
      [slug1Pm, "Hoàng Web Một PM", "0972000001", nextIdem("web_1pm")],
      CASTS.publicApply,
    );
    assert.equal(app1.status, "ACCEPTED");
    const c1 = await queryCycleByPhone("0972000001");
    assert.equal(c1.queue_state, "ASSIGNED");
    assert.equal(c1.assigned_app_user_id, actors.pm1.app);
    assert.equal(c1.assignment_origin, "PRIORITY_WEB_PROJECT_PM");
    assert.ok(Math.abs(Number(c1.priority_days) - 3) < 0.05, `expected ~3d X2 priority, got ${c1.priority_days}`);

    // 3.2 >=2 PMs where brief creator is PM2 (give PM2 lower weight to prove creator wins over load!)
    await rpcOn(
      db,
      "crm_upsert_dispatch_weight_v1",
      [actors.bod.auth, actors.bod.app, actors.pm1.app, 5.00, true, null, "Heavy weight PM1", 0, nextIdem("w_pm1")],
      CASTS.upsertWeight,
    );
    await rpcOn(
      db,
      "crm_upsert_dispatch_weight_v1",
      [actors.bod.auth, actors.bod.app, actors.pm2.app, 0.50, true, null, "Light weight PM2", 0, nextIdem("w_pm2")],
      CASTS.upsertWeight,
    );

    knownApplicantPii.add("0972000002");
    knownApplicantPii.add("Hoàng Web Hai PM Creator");
    await rpcOn(
      db,
      "recruitment_post_public_portal_apply_v1",
      [slug2PmCreatorPm, "Hoàng Web Hai PM Creator", "0972000002", nextIdem("web_2pm_cr")],
      CASTS.publicApply,
    );
    const c2 = await queryCycleByPhone("0972000002");
    assert.equal(c2.queue_state, "ASSIGNED");
    assert.equal(c2.assigned_app_user_id, actors.pm2.app, "brief creator PM2 must win when >=2 PMs");
    assert.equal(c2.assignment_origin, "PRIORITY_WEB_PROJECT_PM");
    assert.ok(Math.abs(Number(c2.priority_days) - 3) < 0.05);

    // 3.3 >=2 PMs where brief creator is Admin (OWNER) -> weighted-load tiebreak among project PMs picks pm1 (score ~0.2 vs pm2 score ~2.0)
    knownApplicantPii.add("0972000003");
    knownApplicantPii.add("Hoàng Web Hai PM Admin");
    await rpcOn(
      db,
      "recruitment_post_public_portal_apply_v1",
      [slug2PmCreatorAdmin, "Hoàng Web Hai PM Admin", "0972000003", nextIdem("web_2pm_adm")],
      CASTS.publicApply,
    );
    const c3 = await queryCycleByPhone("0972000003");
    assert.equal(c3.queue_state, "ASSIGNED");
    assert.equal(c3.assigned_app_user_id, actors.pm1.app, "weighted-load tiebreak among project PMs must pick lower-load/higher-weight PM1");
    assert.equal(c3.assignment_origin, "PRIORITY_WEB_PROJECT_PM");

    // 3.4 0 CRM PMs (PROJ_P4_0PM): auto_weighted_dispatch_enabled=false -> QUEUED
    knownApplicantPii.add("0972000004");
    knownApplicantPii.add("Hoàng Web Không PM Queued");
    await rpcOn(
      db,
      "recruitment_post_public_portal_apply_v1",
      [slug0Pm, "Hoàng Web Không PM Queued", "0972000004", nextIdem("web_0pm_q")],
      CASTS.publicApply,
    );
    const c4 = await queryCycleByPhone("0972000004");
    assert.equal(c4.queue_state, "QUEUED");
    assert.equal(c4.assigned_app_user_id, null);
    assert.equal(c4.assignment_origin, null);
    assert.equal(c4.priority_reclaim_due_at, null);

    // 3.5 0 CRM PMs with auto_weighted_dispatch_enabled=true -> WEIGHTED_AUTO_DISPATCH
    await setDispatchPool(actors.bod, new Map([[actors.agent2.app, { weight: 2.00 }]]));
    await updatePolicy(actors.crmAdmin, { auto_weighted_dispatch_enabled: true, reason: "Enable weighted fallback for 0-PM web test" });
    try {
      knownApplicantPii.add("0972000005");
      knownApplicantPii.add("Hoàng Web Không PM Weighted");
      await rpcOn(
        db,
        "recruitment_post_public_portal_apply_v1",
        [slug0Pm, "Hoàng Web Không PM Weighted", "0972000005", nextIdem("web_0pm_w")],
        CASTS.publicApply,
      );
      const c5 = await queryCycleByPhone("0972000005");
      assert.equal(c5.queue_state, "ASSIGNED");
      assert.equal(c5.assigned_app_user_id, actors.agent2.app);
      assert.equal(c5.assignment_origin, "WEIGHTED_AUTO_DISPATCH");
      assert.equal(c5.priority_reclaim_due_at, null);
    } finally {
      await updatePolicy(actors.crmAdmin, { auto_weighted_dispatch_enabled: false, reason: "Restore auto_weighted_dispatch_enabled=false" });
    }

    // 3.6 Existing protected ASSIGNED cycle -> owner preserved & has_new_inbound_touch = true
    const protectedLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Hoàng Đang Được Bảo Vệ", "0972000006", "MANUAL", null, "PROJ_P4_A", parkId, provinceId, null, null, null, null, true, false, nextIdem("prot_web")],
      CASTS.createManual,
    );
    knownApplicantPii.add("0972000006");
    knownApplicantPii.add("Hoàng Đang Được Bảo Vệ");
    await rpcOn(
      db,
      "recruitment_post_public_portal_apply_v1",
      [slug1Pm, "Hoàng Đang Được Bảo Vệ", "0972000006", nextIdem("web_prot_touch")],
      CASTS.publicApply,
    );
    const c6 = await queryCycleByPhone("0972000006");
    assert.equal(c6.care_cycle_id, protectedLead.care_cycle_id);
    assert.equal(c6.queue_state, "ASSIGNED");
    assert.equal(c6.assigned_app_user_id, actors.agent1.app, "existing protected owner must NOT be overwritten by PM");
    assert.equal(c6.assignment_origin, "MANUAL_CREATE");
    assert.equal(c6.has_new_inbound_touch, true);
  });

  it("4. (d) Cross-project recruitment invariant: PM of Project A works lead -> converts on Project B -> CONVERTED & IMMUNE from reclaim", async () => {
    // 4.1 Lead applies on Project A (PROJ_P4_1PM -> assigned to pm1), then worker enters & confirms on Project B (PROJ_P4_B)
    const crossPhone1 = "0973000001";
    const crossCccd1 = "079200043001";
    knownApplicantPii.add("Nguyễn Chéo Dự Án Một");
    knownApplicantPii.add(crossPhone1);
    knownApplicantPii.add(crossCccd1);

    await rpcOn(
      db,
      "recruitment_post_public_portal_apply_v1",
      [slug1Pm, "Nguyễn Chéo Dự Án Một", crossPhone1, nextIdem("cross_web1")],
      CASTS.publicApply,
    );
    const { rows: [cCross1] } = await db.query(
      `select c.care_cycle_id::text, c.assigned_app_user_id::text, c.assignment_origin, c.priority_reclaim_due_at
         from public.crm_care_cycles c
         join public.crm_contact_phones cp on cp.contact_id = c.contact_id and cp.active = true
        where cp.phone_normalized = $1`,
      [crossPhone1],
    );
    assert.equal(cCross1.assigned_app_user_id, actors.pm1.app);
    assert.equal(cCross1.assignment_origin, "PRIORITY_WEB_PROJECT_PM");
    assert.ok(cCross1.priority_reclaim_due_at);

    // PM1 converts via Tier 1 CCCD directly into Project B (PROJ_P4_B) and worker enters & confirms on Project B
    const t1Cross = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [actors.pm1.auth, actors.pm1.app, cCross1.care_cycle_id, crossCccd1, "Nguyễn Chéo Dự Án Một", "1995-02-14", "MALE", crossPhone1, "Bắc Ninh", "PROJ_P4_B", "Chuyển sang dự án B phù hợp hơn", nextIdem("cross_t1")],
      CASTS.convertTier1Cccd,
    );
    assert.equal(t1Cross.conversion.conversion_status, "WAITING_ENTRY");

    await createSubmittedEntry({
      projectId: "PROJ_P4_B",
      displayName: "Nguyễn Chéo Dự Án Một",
      phone: crossPhone1,
      cccd: crossCccd1,
      workerId: t1Cross.worker_id,
      firstWorkDate: todayVn,
      recruiterId: recPm1Id,
    });

    const { rows: [afterCross1] } = await db.query(
      `select c.queue_state, c.stage, c.priority_reclaim_due_at,
              cv.status as conv_status, cv.marketing_owner_app_user_id::text, de.project_id as confirmed_project_id
         from public.crm_care_cycles c
         join public.crm_conversions cv on cv.care_cycle_id = c.care_cycle_id
         join public.direct_entries de on de.entry_id = cv.entry_id
        where c.care_cycle_id = $1::uuid`,
      [cCross1.care_cycle_id],
    );
    assert.equal(afterCross1.queue_state, "CLOSED");
    assert.equal(afterCross1.stage, "CONVERTED");
    assert.equal(afterCross1.priority_reclaim_due_at, null);
    assert.equal(afterCross1.conv_status, "CONFIRMED");
    assert.equal(afterCross1.marketing_owner_app_user_id, actors.pm1.app);
    assert.equal(afterCross1.confirmed_project_id, "PROJ_P4_B");

    // 4.2 Second cross-project lead in WAITING_ENTRY on Project B with EXPIRED priority_reclaim_due_at -> IMMUNE from both reclaim RPCs!
    const crossPhone2 = "0973000002";
    const crossCccd2 = "079200043002";
    knownApplicantPii.add("Nguyễn Chéo Dự Án Chờ Nhập");
    knownApplicantPii.add(crossPhone2);
    knownApplicantPii.add(crossCccd2);

    await rpcOn(
      db,
      "recruitment_post_public_portal_apply_v1",
      [slug1Pm, "Nguyễn Chéo Dự Án Chờ Nhập", crossPhone2, nextIdem("cross_web2")],
      CASTS.publicApply,
    );
    const { rows: [cCross2] } = await db.query(
      `select c.care_cycle_id::text
         from public.crm_care_cycles c
         join public.crm_contact_phones cp on cp.contact_id = c.contact_id and cp.active = true
        where cp.phone_normalized = $1`,
      [crossPhone2],
    );
    await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [actors.pm1.auth, actors.pm1.app, cCross2.care_cycle_id, crossCccd2, "Nguyễn Chéo Dự Án Chờ Nhập", "1996-06-20", "FEMALE", crossPhone2, "Bắc Ninh", "PROJ_P4_B", "Hẹn nhận việc dự án B", nextIdem("cross_t1_wait")],
      CASTS.convertTier1Cccd,
    );
    await db.query(
      "update public.crm_care_cycles set priority_reclaim_due_at = now() - interval '2 hours' where care_cycle_id = $1::uuid",
      [cCross2.care_cycle_id],
    );

    const cronTry = await rpcOn(db, "crm_reclaim_expired_priority_cycles_internal_v1", [200], CASTS.reclaimInternal);
    assert.equal(cronTry.reclaimed_cycle_ids.includes(cCross2.care_cycle_id), false, "WAITING_ENTRY cross-project cycle must be IMMUNE from cron reclaim");
    const mgrTry = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "RECLAIM_EXPIRED", [cCross2.care_cycle_id], null, null, "Try reclaim WAITING_ENTRY", nextIdem("recl_wait")],
      CASTS.assignClaim,
    );
    assert.equal(mgrTry.affected_count, 0, "WAITING_ENTRY cross-project cycle must be IMMUNE from manager RECLAIM_EXPIRED");
  });

  it("5. (e) Priority reclaim (cron & RECLAIM_EXPIRED) preserving 100% history, anti-self-reclaim on queue & inbox, voluntary RELEASE_TO_QUEUE & webhook safety", async () => {
    const phone1 = "0974000001";
    knownApplicantPii.add("Trần Quá Hạn Ưu Tiên Một");
    knownApplicantPii.add(phone1);

    await rpcOn(
      db,
      "recruitment_post_public_portal_apply_v1",
      [slug1Pm, "Trần Quá Hạn Ưu Tiên Một", phone1, nextIdem("recl_web1")],
      CASTS.publicApply,
    );
    const { rows: [c1] } = await db.query(
      `select c.care_cycle_id::text, c.contact_id::text
         from public.crm_care_cycles c
         join public.crm_contact_phones cp on cp.contact_id = c.contact_id and cp.active = true
        where cp.phone_normalized = $1`,
      [phone1],
    );

    // Attach 100% full history: contact attempt, tag, appointment, inbound+outbound chat messages
    await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [actors.pm1.auth, actors.pm1.app, c1.care_cycle_id, 1, "CALL", "OUTBOUND", "CONNECTED_INTERESTED", true, "Đã trao đổi ca làm và lương", new Date(Date.now() + 2 * 3600_000).toISOString(), "CONTACTING", null, null, false, null, nextIdem("recl_att1")],
      CASTS.recordAttempt,
    );
    const tags = await rpcOn(db, "crm_list_tags_v1", [actors.pm1.auth, actors.pm1.app, false], CASTS.listTags);
    const tagId = tags.items[0].tag_id;
    await rpcOn(
      db,
      "crm_set_care_cycle_tags_v1",
      [actors.pm1.auth, actors.pm1.app, [c1.care_cycle_id], [tagId], "SET", nextIdem("recl_tag1")],
      CASTS.setCycleTags,
    );
    await rpcOn(
      db,
      "crm_upsert_appointment_v1",
      [actors.pm1.auth, actors.pm1.app, c1.care_cycle_id, null, null, "CALLBACK", "SCHEDULED", new Date(Date.now() + 24 * 3600_000).toISOString(), "PROJ_P4_1PM", parkId, null, "Hẹn gọi lại chốt lịch", nextIdem("recl_appt1")],
      CASTS.upsertAppt,
    );
    // SEC-12: Unverified free-text phone matching active ASSIGNED cycle stays isolated & flags needs_human_attention
    const unverifiedProbe = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_p4_recl_1_unverified", "INBOUND_CUSTOMER", "TEXT", "z_p4_in_unv",
        `Em quan tâm công việc, số em là ${phone1}`, "{}", "Trần Quá Hạn Chưa Xác Thực", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(unverifiedProbe.care_cycle_id, null);
    const { rows: [unvConv] } = await db.query(
      "select needs_human_attention from public.crm_conversations where conversation_id = $1::uuid",
      [unverifiedProbe.conversation_id],
    );
    assert.equal(unvConv.needs_human_attention, true);

    // Verified explicit phone widget links conversation to pm1's active cycle c1
    const inMsg = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_p4_recl_1", "INBOUND_CUSTOMER", "TEXT", "z_p4_in_1",
        `Em quan tâm công việc, số em là ${phone1}`, "{}", "Trần Quá Hạn Ưu Tiên Một", null, phone1, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(inMsg.care_cycle_id, c1.care_cycle_id);
    await rpcOn(
      db,
      "crm_record_outbound_message_v1",
      [
        actors.pm1.auth, actors.pm1.app, inMsg.conversation_id, null, null, zaloChannelId,
        "OUTBOUND_AGENT", "TEXT", "Anh gửi lịch phỏng vấn cho em nhé", "z_p4_out_1",
        "{}", "SENT", null, nextIdem("recl_chat1"),
      ],
      CASTS.recordOutbound,
    );

    // Expire priority_reclaim_due_at and run crm_reclaim_expired_priority_cycles_internal_v1
    await db.query(
      "update public.crm_care_cycles set priority_reclaim_due_at = now() - interval '5 minutes' where care_cycle_id = $1::uuid",
      [c1.care_cycle_id],
    );
    const cronRes = await rpcOn(db, "crm_reclaim_expired_priority_cycles_internal_v1", [200], CASTS.reclaimInternal);
    assert.equal(cronRes.reclaimed_count, 1);
    assert.deepEqual(cronRes.reclaimed_cycle_ids, [c1.care_cycle_id]);

    // Verify SAME care_cycle_id, 100% preserved history, and reclaim metadata
    const afterDetail = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.manager.auth, actors.manager.app, c1.care_cycle_id],
      CASTS.cycleDetail,
    );
    assert.equal(afterDetail.cycle.care_cycle_id, c1.care_cycle_id);
    assert.equal(afterDetail.cycle.queue_state, "QUEUED");
    assert.equal(afterDetail.cycle.assigned_app_user_id, null);
    assert.equal(afterDetail.cycle.priority_reclaim_due_at, null);
    assert.equal(afterDetail.cycle.previous_assigned_app_user_id, actors.pm1.app);
    assert.equal(afterDetail.cycle.last_reclaim_reason, "PRIORITY_WINDOW_EXPIRED:PRIORITY_WEB_PROJECT_PM");
    assert.equal(afterDetail.cycle.reclaimed_to_pool_count, 1);
    assert.equal(afterDetail.attempts.length, 1, "100% contact attempts preserved");
    assert.equal(afterDetail.appointments.length, 1, "100% appointments preserved");
    assert.deepEqual(afterDetail.cycle.tags.map((t) => t.tag_id), [tagId], "100% tags preserved");

    const threadAfter = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.manager.auth, actors.manager.app, inMsg.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.equal(threadAfter.messages.length, 2, "100% chat messages preserved");

    // Non-manager pm1 blocked on BOTH queue CLAIM and inbox CLAIM (PT403 CRM_FORBIDDEN)
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.pm1.auth, actors.pm1.app, "CLAIM", [c1.care_cycle_id], null, null, null, nextIdem("self_q_blk")],
      CASTS.assignClaim,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await expectRpcError(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.pm1.auth, actors.pm1.app, "CLAIM", inMsg.conversation_id, null, null, nextIdem("self_inb_blk")],
      CASTS.assignConv,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // Manager explicit ASSIGN back to pm1 SUCCEEDS!
    const mgrAssignBack = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", [c1.care_cycle_id], actors.pm1.app, null, "Quản lý giao lại có chủ đích", nextIdem("mgr_assign_back")],
      CASTS.assignClaim,
    );
    assert.equal(mgrAssignBack.affected_count, 1);

    // Voluntary RELEASE_TO_QUEUE: reason < 3 chars -> PT400; non-owner -> PT403; owner with reason >= 3 -> succeeds & preserves history!
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.pm1.auth, actors.pm1.app, "RELEASE_TO_QUEUE", [c1.care_cycle_id], null, null, "ab", nextIdem("rel_short")],
      CASTS.assignClaim,
      "PT400",
    );
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.agent2.auth, actors.agent2.app, "RELEASE_TO_QUEUE", [c1.care_cycle_id], null, null, "Người khác trả giúp", nextIdem("rel_nonowner")],
      CASTS.assignClaim,
      "PT403",
    );
    const relRes = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.pm1.auth, actors.pm1.app, "RELEASE_TO_QUEUE", [c1.care_cycle_id], null, null, "Khách cần tuyển dự án khác, trả kho chung", nextIdem("rel_ok")],
      CASTS.assignClaim,
    );
    assert.equal(relRes.affected_count, 1);
    const afterRel = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.manager.auth, actors.manager.app, c1.care_cycle_id],
      CASTS.cycleDetail,
    );
    assert.equal(afterRel.cycle.queue_state, "QUEUED");
    assert.equal(afterRel.cycle.previous_assigned_app_user_id, actors.pm1.app);
    assert.equal(afterRel.cycle.last_reclaim_reason, "Khách cần tuyển dự án khác, trả kho chung");
    assert.equal(afterRel.cycle.reclaimed_to_pool_count, 2);
    assert.equal(afterRel.attempts.length, 1);
    assert.equal(afterRel.appointments.length, 1);

    // Agent2 CLAIM denied PT403; Manager assigns the released cycle to agent2 cleanly
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.agent2.auth, actors.agent2.app, "CLAIM", [c1.care_cycle_id], null, null, null, nextIdem("ag2_claim_rel_deny")],
      CASTS.assignClaim,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    const ag2Assigned = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", [c1.care_cycle_id], actors.agent2.app, null, "Giao lại cho agent2", nextIdem("ag2_claim_rel")],
      CASTS.assignClaim,
    );
    assert.equal(ag2Assigned.affected_count, 1);

    // Manager RECLAIM_EXPIRED also reclaims a second expired priority cycle (and preserves active priority window against unworked_reclaim_hours)
    const phone2 = "0974000002";
    knownApplicantPii.add("Trần Quá Hạn Ưu Tiên Hai");
    knownApplicantPii.add(phone2);
    await rpcOn(
      db,
      "recruitment_post_public_portal_apply_v1",
      [slug1Pm, "Trần Quá Hạn Ưu Tiên Hai", phone2, nextIdem("recl_web2")],
      CASTS.publicApply,
    );
    const { rows: [c2] } = await db.query(
      `select c.care_cycle_id::text from public.crm_care_cycles c
         join public.crm_contact_phones cp on cp.contact_id = c.contact_id and cp.active = true
        where cp.phone_normalized = $1`,
      [phone2],
    );
    // Still inside priority window (priority_reclaim_due_at > now) even if assigned_at > 24h ago -> NOT reclaimed!
    await db.query(
      "update public.crm_care_cycles set assigned_at = now() - interval '36 hours' where care_cycle_id = $1::uuid",
      [c2.care_cycle_id],
    );
    const earlyTry = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "RECLAIM_EXPIRED", [c2.care_cycle_id], null, null, "Early try", nextIdem("recl_early")],
      CASTS.assignClaim,
    );
    assert.equal(earlyTry.affected_count, 0, "active priority window must protect lead from unworked_reclaim_hours");

    // Once priority_reclaim_due_at expires -> RECLAIM_EXPIRED reclaims it cleanly
    await db.query(
      "update public.crm_care_cycles set priority_reclaim_due_at = now() - interval '1 minute' where care_cycle_id = $1::uuid",
      [c2.care_cycle_id],
    );
    const mgrReclaim = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "RECLAIM_EXPIRED", [c2.care_cycle_id], null, null, "Thu hồi hết hạn ưu tiên", nextIdem("recl_mgr_ok")],
      CASTS.assignClaim,
    );
    assert.equal(mgrReclaim.affected_count, 1);

    // Safety polish (#940): expired-protection webhook requeue on an active priority cycle clears priority_reclaim_due_at without 23514
    const phone3 = "0974000003";
    knownApplicantPii.add("Trần Webhook Hết Bảo Vệ");
    knownApplicantPii.add(phone3);
    await rpcOn(
      db,
      "recruitment_post_public_portal_apply_v1",
      [slug1Pm, "Trần Webhook Hết Bảo Vệ", phone3, nextIdem("recl_web3")],
      CASTS.publicApply,
    );
    const { rows: [c3] } = await db.query(
      `select c.care_cycle_id::text from public.crm_care_cycles c
         join public.crm_contact_phones cp on cp.contact_id = c.contact_id and cp.active = true
        where cp.phone_normalized = $1`,
      [phone3],
    );
    await db.query(
      "update public.crm_care_cycles set assigned_at = now() - interval '45 days', priority_reclaim_due_at = now() + interval '2 days' where care_cycle_id = $1::uuid",
      [c3.care_cycle_id],
    );
    // Start a phone-less social conversation first (with Ads auto-assign off so initial chat has no cycle),
    // then share phone3 so webhook merge hits the expired-protection requeue branch
    await setAutoAssignAdsToTelesale(false);
    await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_p4_requeue_3", "INBOUND_CUSTOMER", "TEXT", "z_p4_req_3a",
        "Em muốn hỏi việc làm ạ", "{}", "Trần Webhook Hết Bảo Vệ", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    // SEC-12: Unverified free-text phone must NOT hijack/requeue an active ASSIGNED cycle
    const whUnverifiedRequeue = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_p4_requeue_3", "INBOUND_CUSTOMER", "TEXT", "z_p4_req_3b_ft",
        `Em nhắn lại SĐT ${phone3}`, "{}", "Trần Webhook Hết Bảo Vệ", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(whUnverifiedRequeue.care_cycle_id, null);
    // Verified explicit phone share hits the expired-protection requeue branch cleanly
    const whRequeue = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_p4_requeue_3", "INBOUND_CUSTOMER", "TEXT", "z_p4_req_3b",
        `Xác nhận chia sẻ SĐT`, "{}", "Trần Webhook Hết Bảo Vệ", null, phone3, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(whRequeue.care_cycle_id, c3.care_cycle_id);
    const { rows: [c3After] } = await db.query(
      "select queue_state, priority_reclaim_due_at from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [c3.care_cycle_id],
    );
    assert.equal(c3After.queue_state, "QUEUED");
    assert.equal(c3After.priority_reclaim_due_at, null);
  });

  it("6. (f) BoD 0-PII Dispatch Weights RBAC + 100-lead weighted dispatch (1.50 vs 1.00) + strict max_open_assigned + previous_assigned exclusion", async () => {
    // 6.1 RBAC & 0-PII check
    const bodList = await rpcOn(db, "crm_list_dispatch_weights_v1", [actors.bod.auth, actors.bod.app], CASTS.listWeights);
    assert.equal(bodList.can_edit_weights, true);
    assert.ok(bodList.items.length >= 6);
    const serialized = JSON.stringify(bodList);
    const noUuids = serialized.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>");
    assert.equal(/(^|[^0-9])0[0-9]{9,10}([^0-9]|$)/.test(noUuids), false, "dispatch weights payload must have 0 phone numbers");
    assert.equal(/[0-9]{12}/.test(noUuids), false, "dispatch weights payload must have 0 12-digit CCCDs");
    for (const badKey of ['"primary_phone"', '"national_id"', '"cccd"', '"contact_id"', '"worker_id"']) {
      assert.equal(serialized.includes(badKey), false, `dispatch weights payload must not leak ${badKey}`);
    }
    for (const token of knownApplicantPii) {
      assert.equal(serialized.includes(token), false, `dispatch weights leaked applicant PII token: ${token}`);
    }

    const adminList = await rpcOn(db, "crm_list_dispatch_weights_v1", [actors.crmAdmin.auth, actors.crmAdmin.app], CASTS.listWeights);
    assert.equal(adminList.can_edit_weights, true);

    const mgrList = await rpcOn(db, "crm_list_dispatch_weights_v1", [actors.manager.auth, actors.manager.app], CASTS.listWeights);
    assert.equal(mgrList.can_edit_weights, true, "Migration #352: CRM_MANAGER can manage Telesale & weights");
    assert.equal(mgrList.can_manage_telesale, true);
    // Legacy v1 remains BoD/Admin-only while v2 serves Manager/Admin Telesale management
    await expectRpcError(
      db,
      "crm_upsert_dispatch_weight_v1",
      [actors.manager.auth, actors.manager.app, actors.agent1.app, 1.5, true, null, "Manager forbidden on v1", null, nextIdem("mgr_w_deny")],
      CASTS.upsertWeight,
      "PT403",
    );

    await expectRpcError(db, "crm_list_dispatch_weights_v1", [actors.agent1.auth, actors.agent1.app], CASTS.listWeights, "PT403");
    await expectRpcError(
      db,
      "crm_upsert_dispatch_weight_v1",
      [actors.agent1.auth, actors.agent1.app, actors.agent1.app, 2.0, true, null, "Agent forbidden", null, nextIdem("ag_w_deny")],
      CASTS.upsertWeight,
      "PT403",
    );

    // BoD & Admin upsert + OCC conflict check
    const ag1Item = bodList.items.find((i) => i.app_user_id === actors.agent1.app);
    const bodSave = await rpcOn(
      db,
      "crm_upsert_dispatch_weight_v1",
      [actors.bod.auth, actors.bod.app, actors.agent1.app, 1.25, true, 50, "BoD đặt trọng số", ag1Item.version, nextIdem("bod_w_ok")],
      CASTS.upsertWeight,
    );
    assert.equal(bodSave.weight.allocation_weight, 1.25);
    assert.equal(bodSave.weight.version, ag1Item.version + 1);

    await expectRpcError(
      db,
      "crm_upsert_dispatch_weight_v1",
      [actors.crmAdmin.auth, actors.crmAdmin.app, actors.agent1.app, 1.75, true, 50, "Stale version", ag1Item.version, nextIdem("adm_w_stale")],
      CASTS.upsertWeight,
      "PT409",
      /VERSION_CONFLICT/,
    );
    const admSave = await rpcOn(
      db,
      "crm_upsert_dispatch_weight_v1",
      [actors.crmAdmin.auth, actors.crmAdmin.app, actors.agent1.app, 1.75, true, null, "Admin cập nhật", bodSave.weight.version, nextIdem("adm_w_ok")],
      CASTS.upsertWeight,
    );
    assert.equal(admSave.weight.allocation_weight, 1.75);
    assert.equal(admSave.weight.version, bodSave.weight.version + 1);

    // 6.2 100-lead statistical test: Agent A (weight 1.50) vs Agent B (weight 1.00) -> Agent A receives 52..68 leads
    const statAgentA = await seedUser("p4.stat.a", "MKT Stat Agent A");
    const statAgentB = await seedUser("p4.stat.b", "MKT Stat Agent B");
    await assignUserToGroup(statAgentA, agentGroupId);
    await assignUserToGroup(statAgentB, agentGroupId);

    // Migration #352: disable immediate Ads auto-assign while seeding 100 QUEUED external leads for manual AUTO_DISPATCH_WEIGHTED verification
    await setAutoAssignAdsToTelesale(false);
    await setDispatchPool(
      actors.bod,
      new Map([
        [statAgentA.app, { weight: 1.50, maxOpen: null, note: "1.5x weight" }],
        [statAgentB.app, { weight: 1.00, maxOpen: null, note: "1.0x weight" }],
      ]),
    );

    const statCycleIds = [];
    for (let i = 0; i < 100; i++) {
      const phone = `0975${String(100000 + i).padStart(6, "0")}`;
      const lead = await rpcOn(
        db,
        "crm_ingest_external_lead_v1",
        [
          nextIdem(`stat100_${i}`), "ZALO_OA", `Ứng Viên Stat ${i}`, phone,
          null, "PROJ_P4_A", parkId, provinceId, null, null, null, null, null, "{}",
        ],
        CASTS.ingestExternal,
      );
      statCycleIds.push(lead.care_cycle_id);
    }

    const dispatch100 = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED", statCycleIds, null, null, "Chia 100 lead theo trọng số", nextIdem("disp100")],
      CASTS.assignClaim,
    );
    assert.equal(dispatch100.dispatched_count, 100);
    assert.equal(dispatch100.skipped_count, 0);
    const countA = dispatch100.assignments.filter((a) => a.assigned_app_user_id === statAgentA.app).length;
    const countB = dispatch100.assignments.filter((a) => a.assigned_app_user_id === statAgentB.app).length;
    assert.equal(countA + countB, 100);
    assert.ok(
      countA >= 52 && countA <= 68,
      `expected Agent A (weight 1.50 vs 1.00) to receive 52..68 of 100 leads, got ${countA} (B=${countB})`,
    );

    // 6.3 Strict max_open_assigned cap + previous_assigned_app_user_id exclusion
    const capAgentA = await seedUser("p4.cap.a", "MKT Cap Agent A");
    const capAgentB = await seedUser("p4.cap.b", "MKT Cap Agent B");
    await assignUserToGroup(capAgentA, agentGroupId);
    await assignUserToGroup(capAgentB, agentGroupId);

    await setDispatchPool(
      actors.bod,
      new Map([
        [capAgentA.app, { weight: 5.00, maxOpen: 3, note: "Cap 3" }],
        [capAgentB.app, { weight: 1.00, maxOpen: 2, note: "Cap 2" }],
      ]),
    );

    const capCycleIds = [];
    for (let i = 0; i < 8; i++) {
      const lead = await rpcOn(
        db,
        "crm_ingest_external_lead_v1",
        [
          nextIdem(`cap8_${i}`), "FACEBOOK", `Ứng Viên Cap ${i}`, `097610000${i}`,
          null, "PROJ_P4_A", parkId, provinceId, null, null, null, null, null, "{}",
        ],
        CASTS.ingestExternal,
      );
      capCycleIds.push(lead.care_cycle_id);
    }

    const capDispatch = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED", capCycleIds, null, null, "Kiểm tra trần max_open_assigned", nextIdem("disp_cap")],
      CASTS.assignClaim,
    );
    assert.equal(capDispatch.dispatched_count, 5, "total dispatched must stop strictly at 3 + 2 = 5");
    assert.equal(capDispatch.skipped_count, 3, "3 leads remain QUEUED once all agents hit max_open_assigned");
    const capAIds = capDispatch.assignments.filter((a) => a.assigned_app_user_id === capAgentA.app).map((a) => a.care_cycle_id);
    const capBIds = capDispatch.assignments.filter((a) => a.assigned_app_user_id === capAgentB.app).map((a) => a.care_cycle_id);
    assert.equal(capAIds.length, 3);
    assert.equal(capBIds.length, 2);

    // Exclusion of previous_assigned_app_user_id: release capAgentA's 3 leads, raise caps, dispatch -> ALL 3 go to capAgentB despite capAgentA having 5.00 weight!
    await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [capAgentA.auth, capAgentA.app, "RELEASE_TO_QUEUE", capAIds, null, null, "Trả kho để kiểm tra loại trừ người giữ cũ", nextIdem("rel_capA")],
      CASTS.assignClaim,
    );
    await setDispatchPool(
      actors.bod,
      new Map([
        [capAgentA.app, { weight: 5.00, maxOpen: 20, note: "High weight but excluded" }],
        [capAgentB.app, { weight: 1.00, maxOpen: 20, note: "Fallback non-previous" }],
      ]),
    );
    const exclDispatch = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED", capAIds, null, null, "Chia lại loại trừ người cũ", nextIdem("disp_excl")],
      CASTS.assignClaim,
    );
    assert.equal(exclDispatch.dispatched_count, 3);
    assert.ok(
      exclDispatch.assignments.every((a) => a.assigned_app_user_id === capAgentB.app),
      "AUTO_DISPATCH_WEIGHTED must exclude previous_assigned_app_user_id when another eligible agent exists",
    );
  });

  it("7. (g) Real PG18 multi-connection concurrency race across AUTO_DISPATCH_WEIGHTED, CLAIM & RECLAIM_EXPIRED (0 deadlocks, 0 23505, 0 double-assign)", async () => {
    await setDispatchPool(
      actors.bod,
      new Map([
        [actors.agent1.app, { weight: 1.50, maxOpen: null }],
        [actors.agent2.app, { weight: 1.00, maxOpen: null }],
      ]),
    );

    // Seed 12 fresh QUEUED cycles for AUTO_DISPATCH_WEIGHTED vs CLAIM race
    const queuedRaceIds = [];
    for (let i = 0; i < 12; i++) {
      const lead = await rpcOn(
        db,
        "crm_ingest_external_lead_v1",
        [
          nextIdem(`race_q_${i}`), "ZALO_OA", `Race Queued ${i}`, `0977${String(200000 + i).padStart(6, "0")}`,
          null, "PROJ_P4_A", parkId, provinceId, null, null, null, null, null, "{}",
        ],
        CASTS.ingestExternal,
      );
      queuedRaceIds.push(lead.care_cycle_id);
    }

    // Seed 6 expired priority ASSIGNED cycles for concurrent RECLAIM_EXPIRED vs internal cron reclaim
    const expiredRaceIds = [];
    for (let i = 0; i < 6; i++) {
      const phone = `0977${String(300000 + i).padStart(6, "0")}`;
      await rpcOn(
        db,
        "recruitment_post_public_portal_apply_v1",
        [slug1Pm, `Race Expired ${i}`, phone, nextIdem(`race_exp_${i}`)],
        CASTS.publicApply,
      );
      const { rows: [c] } = await db.query(
        `select c.care_cycle_id::text from public.crm_care_cycles c
           join public.crm_contact_phones cp on cp.contact_id = c.contact_id and cp.active = true
          where cp.phone_normalized = $1`,
        [phone],
      );
      expiredRaceIds.push(c.care_cycle_id);
    }
    await db.query(
      "update public.crm_care_cycles set priority_reclaim_due_at = now() - interval '3 minutes' where care_cycle_id = any($1::uuid[])",
      [expiredRaceIds],
    );

    const mgrRace2 = await seedUser("p4.mgr.race2", "P4 Manager Race 2");
    await assignUserToGroup(mgrRace2, managerGroupId);

    const conns = await Promise.all(
      Array.from({ length: 6 }, (_, i) => connect(port, "postgres", `crm_p4_race_${i}`)),
    );
    clients.push(...conns);

    const settled = await Promise.allSettled([
      rpcOn(conns[0], "crm_assign_or_claim_cycles_v1", [actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED", queuedRaceIds, null, null, "Race dispatch targeted", nextIdem("r_disp1")], CASTS.assignClaim),
      rpcOn(conns[1], "crm_assign_or_claim_cycles_v1", [actors.crmAdmin.auth, actors.crmAdmin.app, "AUTO_DISPATCH_WEIGHTED", null, null, 20, "Race dispatch pool", nextIdem("r_disp2")], CASTS.assignClaim),
      rpcOn(conns[2], "crm_assign_or_claim_cycles_v1", [OWNER.auth, OWNER.app, "CLAIM", queuedRaceIds, null, null, null, nextIdem("r_claim1")], CASTS.assignClaim),
      rpcOn(conns[3], "crm_assign_or_claim_cycles_v1", [mgrRace2.auth, mgrRace2.app, "CLAIM", null, null, 12, null, nextIdem("r_claim2")], CASTS.assignClaim),
      rpcOn(conns[4], "crm_assign_or_claim_cycles_v1", [actors.manager.auth, actors.manager.app, "RECLAIM_EXPIRED", expiredRaceIds, null, null, "Race reclaim mgr", nextIdem("r_recl1")], CASTS.assignClaim),
      rpcOn(conns[5], "crm_reclaim_expired_priority_cycles_internal_v1", [50], CASTS.reclaimInternal),
    ]);

    for (const [idx, r] of settled.entries()) {
      assert.equal(
        r.status,
        "fulfilled",
        `race connection #${idx} must not fail/deadlock (code=${r.reason?.code}): ${r.reason?.message}`,
      );
    }

    // Zero double-assignment across the 4 assign/claim workers on queuedRaceIds
    const queuedSet = new Set(queuedRaceIds);
    const assignedHits = settled
      .slice(0, 4)
      .flatMap((r) => r.value.affected_cycle_ids)
      .filter((id) => queuedSet.has(id));
    assert.equal(new Set(assignedHits).size, assignedHits.length, "0 double-assigned cycles across concurrent AUTO_DISPATCH_WEIGHTED & CLAIM");
    assert.equal(assignedHits.length, queuedRaceIds.length, "all 12 queued race cycles assigned exactly once");

    // Zero double-reclaim across manager RECLAIM_EXPIRED & internal cron reclaim
    const expiredSet = new Set(expiredRaceIds);
    const reclaimedByMgr = settled[4].value.affected_cycle_ids.filter((id) => expiredSet.has(id));
    const reclaimedByCron = settled[5].value.reclaimed_cycle_ids.filter((id) => expiredSet.has(id));
    const reclaimedAll = [...reclaimedByMgr, ...reclaimedByCron];
    assert.equal(new Set(reclaimedAll).size, reclaimedAll.length, "0 double-reclaimed cycles across concurrent RECLAIM_EXPIRED & cron");
    assert.equal(reclaimedAll.length, expiredRaceIds.length, "all 6 expired priority cycles reclaimed cleanly");

    // Verify DB consistency: all 12 queued race cycles are ASSIGNED to 1 owner
    const { rows: dbQueued } = await db.query(
      "select care_cycle_id::text, queue_state, assigned_app_user_id::text from public.crm_care_cycles where care_cycle_id = any($1::uuid[])",
      [queuedRaceIds],
    );
    assert.equal(dbQueued.length, 12);
    for (const row of dbQueued) {
      assert.equal(row.queue_state, "ASSIGNED");
      assert.ok(row.assigned_app_user_id);
    }
  });

  it("8. (h) crm_peek_idempotency_v1: { found: false } before send -> { found: true, request_hash, response_payload } after crm_record_outbound_message_v1", async () => {
    // Seed a conversation owned by agent1
    const inConv = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_p4_peek_01", "INBOUND_CUSTOMER", "TEXT", "z_p4_peek_in",
        "Em hỏi lịch nhận việc", "{}", "Lê Kiểm Tra Peek", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    await expectRpcError(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.agent1.auth, actors.agent1.app, "CLAIM", inConv.conversation_id, null, null, nextIdem("peek_claim_deny")],
      CASTS.assignConv,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", inConv.conversation_id, actors.agent1.app, "Giao hội thoại test peek", nextIdem("peek_claim")],
      CASTS.assignConv,
    );

    const outKey = nextIdem("peek_out_msg");

    // RBAC & validation guards
    await expectRpcError(
      db,
      "crm_peek_idempotency_v1",
      [actors.bod.auth, actors.bod.app, "RECORD_OUTBOUND_MESSAGE", outKey],
      CASTS.peekIdempotency,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_peek_idempotency_v1",
      [actors.agent1.auth, actors.agent1.app, "UNSUPPORTED_OP", outKey],
      CASTS.peekIdempotency,
      "PT400",
    );

    // Before send -> { found: false } for both canonical name & RPC alias
    const beforeCanon = await rpcOn(
      db,
      "crm_peek_idempotency_v1",
      [actors.agent1.auth, actors.agent1.app, "RECORD_OUTBOUND_MESSAGE", outKey],
      CASTS.peekIdempotency,
    );
    assert.deepEqual(beforeCanon, { found: false });

    const beforeAlias = await rpcOn(
      db,
      "crm_peek_idempotency_v1",
      [actors.agent1.auth, actors.agent1.app, "crm_record_outbound_message_v1", outKey],
      CASTS.peekIdempotency,
    );
    assert.deepEqual(beforeAlias, { found: false });

    // Record outbound message
    const sent = await rpcOn(
      db,
      "crm_record_outbound_message_v1",
      [
        actors.agent1.auth, actors.agent1.app, inConv.conversation_id, null, null, zaloChannelId,
        "OUTBOUND_AGENT", "TEXT", "Chào bạn, lịch phỏng vấn sáng mai 8h nhé!", "z_p4_peek_out_1",
        "{}", "SENT", null, outKey,
      ],
      CASTS.recordOutbound,
    );
    assert.ok(sent.message_id);

    // After send (without pre_send_fingerprint) -> { found: true, request_hash, response_payload, message_body_text }
    const afterCanon = await rpcOn(
      db,
      "crm_peek_idempotency_v1",
      [actors.agent1.auth, actors.agent1.app, "RECORD_OUTBOUND_MESSAGE", outKey],
      CASTS.peekIdempotency,
    );
    assert.equal(afterCanon.found, true);
    assert.match(afterCanon.request_hash, /^[0-9a-f]{64}$/);
    assert.equal(afterCanon.response_payload.message_id, sent.message_id);
    assert.equal(afterCanon.response_payload.conversation_id, inConv.conversation_id);
    assert.equal(afterCanon.response_payload.delivery_status, "SENT");
    assert.equal("pre_send_fingerprint" in afterCanon.response_payload, false, "pre_send_fingerprint omitted when absent");
    assert.equal(afterCanon.message_body_text, "Chào bạn, lịch phỏng vấn sáng mai 8h nhé!");

    const afterAlias = await rpcOn(
      db,
      "crm_peek_idempotency_v1",
      [actors.agent1.auth, actors.agent1.app, "crm_record_outbound_message_v1", outKey],
      CASTS.peekIdempotency,
    );
    assert.deepEqual(afterAlias, afterCanon);

    // Send with attachment_meta.pre_send_fingerprint -> persisted in response_payload & stripped from crm_conversation_messages.attachment_meta
    const outKeyFp = nextIdem("peek_out_fp");
    const fpHash = sha256("OUTBOUND_AGENT|TEXT|Nhắc lại lịch phỏng vấn lúc 8h sáng!");
    const sentFp = await rpcOn(
      db,
      "crm_record_outbound_message_v1",
      [
        actors.agent1.auth, actors.agent1.app, inConv.conversation_id, null, null, zaloChannelId,
        "OUTBOUND_AGENT", "TEXT", "Nhắc lại lịch phỏng vấn lúc 8h sáng!", "z_p4_peek_out_2",
        JSON.stringify({ pre_send_fingerprint: fpHash, custom_tag: "ok" }), "SENT", null, outKeyFp,
      ],
      CASTS.recordOutbound,
    );
    assert.ok(sentFp.message_id);
    assert.equal(sentFp.pre_send_fingerprint, fpHash);

    const afterFp = await rpcOn(
      db,
      "crm_peek_idempotency_v1",
      [actors.agent1.auth, actors.agent1.app, "RECORD_OUTBOUND_MESSAGE", outKeyFp],
      CASTS.peekIdempotency,
    );
    assert.equal(afterFp.found, true);
    assert.equal(afterFp.response_payload.pre_send_fingerprint, fpHash);
    assert.equal(afterFp.message_body_text, "Nhắc lại lịch phỏng vấn lúc 8h sáng!");

    const { rows: [storedMsg] } = await db.query(
      "select attachment_meta from public.crm_conversation_messages where message_id = $1::uuid",
      [sentFp.message_id],
    );
    assert.equal("pre_send_fingerprint" in storedMsg.attachment_meta, false, "pre_send_fingerprint must be stripped from stored attachment_meta");
    assert.equal(storedMsg.attachment_meta.custom_tag, "ok");

    // Actor isolation: agent2 cannot see agent1's idempotency record
    const otherActor = await rpcOn(
      db,
      "crm_peek_idempotency_v1",
      [actors.agent2.auth, actors.agent2.app, "RECORD_OUTBOUND_MESSAGE", outKey],
      CASTS.peekIdempotency,
    );
    assert.deepEqual(otherActor, { found: false });
  });

  it("9. (i) Offboarding target_project_id isolation (no old contact/entry project leak) & campaign fallback", async () => {
    const work40Ago = await addDaysVn(todayVn, -40);
    const off5Ago = await addDaysVn(todayVn, -5);

    // 9.1 Returning former contact with old crm_contacts.desired_project_id='PROJ_P4_B' and desired_industrial_park_id=parkId:
    // Manual enqueue with p_target_project_id=null and no campaign -> target_project_id IS NULL & target_industrial_park_id IS NULL,
    // while raw_context preserves previous_project_id & old_project_id = 'PROJ_P4_A'.
    const phoneEnqNull = "0979000101";
    const priorManual = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Nguyễn Tái Tuyển Null", phoneEnqNull,
        "MANUAL", null, "PROJ_P4_B", parkId, provinceId, null, null, null, null,
        true, false, nextIdem("off_fix_prior_manual"),
      ],
      CASTS.createManual,
    );
    knownApplicantPii.add("Nguyễn Tái Tuyển Null");
    knownApplicantPii.add(phoneEnqNull);
    await expectRpcError(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.agent1.auth, actors.agent1.app, priorManual.care_cycle_id, 1,
        "CALL", "OUTBOUND", "CONNECTED_NOT_INTERESTED", true, "Đóng cycle cũ",
        null, "CLOSED_NO_CONVERT", "NOT_INTERESTED", null, false, null, nextIdem("off_fix_close_prior_deny"),
      ],
      CASTS.recordAttempt,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.manager.auth, actors.manager.app, priorManual.care_cycle_id, 1,
        "CALL", "OUTBOUND", "CONNECTED_NOT_INTERESTED", true, "Đóng cycle cũ",
        null, "CLOSED_NO_CONVERT", "NOT_INTERESTED", null, false, null, nextIdem("off_fix_close_prior"),
      ],
      CASTS.recordAttempt,
    );

    const wEnqNull = await createWorkerProfile({
      displayName: "Nguyễn Tái Tuyển Null",
      phone: phoneEnqNull,
      cccd: "079200090101",
    });
    const eEnqNull = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Nguyễn Tái Tuyển Null",
      phone: phoneEnqNull,
      cccd: wEnqNull.cccd,
      workerId: wEnqNull.workerId,
      firstWorkDate: work40Ago,
      recruiterId: recHrpId,
      statusEvents: [
        { status: "ON", effectiveDate: work40Ago },
        { status: "OFF", effectiveDate: off5Ago, leaveReason: "Xin nghỉ cá nhân" },
      ],
      disableOffboardingAutoTrigger: true,
    });

    const enqNullRes = await rpcOn(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [
        actors.manager.auth, actors.manager.app,
        [eEnqNull.entryId], false, null, null, null, nextIdem("enq_off_null"),
      ],
      CASTS.enqueueOffboarding,
    );
    assert.equal(enqNullRes.enqueued_count, 1);
    const cycleEnqNullId = enqNullRes.enqueued[0].care_cycle_id;
    const { rows: [cycleEnqNull] } = await db.query(
      `select c.target_project_id, c.target_industrial_park_id, ls.raw_context
         from public.crm_care_cycles c
         join public.crm_lead_sources ls on ls.care_cycle_id = c.care_cycle_id
        where c.care_cycle_id = $1::uuid`,
      [cycleEnqNullId],
    );
    assert.equal(cycleEnqNull.target_project_id, null, "enqueue without project/campaign must open cycle with target_project_id = NULL even when contact had old desired_project_id");
    assert.equal(cycleEnqNull.target_industrial_park_id, null, "enqueue without park/campaign must open cycle with target_industrial_park_id = NULL");
    assert.equal(cycleEnqNull.raw_context.previous_project_id, "PROJ_P4_A");
    assert.equal(cycleEnqNull.raw_context.old_project_id, "PROJ_P4_A");

    // 9.2 Enqueue with a campaign specifying target_project_id='PROJ_P4_B' and target_industrial_park_id=parkId:
    // Sets target_project_id = campaign.target_project_id ('PROJ_P4_B'), NOT entry's old project ('PROJ_P4_A').
    const campRes = await rpcOn(
      db,
      "crm_upsert_campaign_v1",
      [
        actors.manager.auth, actors.manager.app, null, null,
        "CAMP_OFF_FALLBACK_P4", "Chiến dịch Tái tuyển Dự án B", "OFFBOARDING",
        "PROJ_P4_B", parkId, actors.manager.app, true, nextIdem("camp_off_fallback"),
      ],
      CASTS.upsertCampaign,
    );
    const campaignId = campRes.campaign_id;

    const wEnqCamp = await createWorkerProfile({
      displayName: "Trần Tái Tuyển Campaign",
      phone: "0979000102",
      cccd: "079200090102",
    });
    const eEnqCamp = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Trần Tái Tuyển Campaign",
      phone: "0979000102",
      cccd: wEnqCamp.cccd,
      workerId: wEnqCamp.workerId,
      firstWorkDate: work40Ago,
      recruiterId: recHrpId,
      statusEvents: [
        { status: "ON", effectiveDate: work40Ago },
        { status: "OFF", effectiveDate: off5Ago, leaveReason: "Hết hợp đồng" },
      ],
      disableOffboardingAutoTrigger: true,
    });

    const enqCampRes = await rpcOn(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [
        actors.manager.auth, actors.manager.app,
        [eEnqCamp.entryId], false, null, null, campaignId, nextIdem("enq_off_camp"),
      ],
      CASTS.enqueueOffboarding,
    );
    assert.equal(enqCampRes.enqueued_count, 1);
    const cycleEnqCampId = enqCampRes.enqueued[0].care_cycle_id;
    const { rows: [cycleEnqCamp] } = await db.query(
      `select c.target_project_id, c.target_industrial_park_id::text, ls.raw_context
         from public.crm_care_cycles c
         join public.crm_lead_sources ls on ls.care_cycle_id = c.care_cycle_id
        where c.care_cycle_id = $1::uuid`,
      [cycleEnqCampId],
    );
    assert.equal(cycleEnqCamp.target_project_id, "PROJ_P4_B", "campaign target_project_id must apply instead of old entry project_id");
    assert.equal(cycleEnqCamp.target_industrial_park_id, parkId, "campaign target_industrial_park_id must apply");
    assert.equal(cycleEnqCamp.raw_context.previous_project_id, "PROJ_P4_A");
    assert.equal(cycleEnqCamp.raw_context.old_project_id, "PROJ_P4_A");

    // 9.3 Automatic OFF trigger crm__internal_trg_employment_status_offboarding on returning contact with old desired_project_id:
    // Opens cycle with target_project_id IS NULL while preserving previous_project_id / old_project_id in raw_context.
    const phoneTrg = "0979000103";
    const priorTrgManual = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Phạm Trigger Offboarding", phoneTrg,
        "MANUAL", null, "PROJ_P4_B", parkId, provinceId, null, null, null, null,
        true, false, nextIdem("off_trg_prior_manual"),
      ],
      CASTS.createManual,
    );
    knownApplicantPii.add("Phạm Trigger Offboarding");
    knownApplicantPii.add(phoneTrg);
    await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [
        actors.manager.auth, actors.manager.app, priorTrgManual.care_cycle_id, 1,
        "CALL", "OUTBOUND", "CONNECTED_NOT_INTERESTED", true, "Đóng cycle cũ trigger",
        null, "CLOSED_NO_CONVERT", "NOT_INTERESTED", null, false, null, nextIdem("off_trg_close_prior"),
      ],
      CASTS.recordAttempt,
    );
    await db.query(
      "update public.crm_care_cycles set closed_at = now() - interval '30 days' where care_cycle_id = $1::uuid",
      [priorTrgManual.care_cycle_id],
    );

    const wTrgNull = await createWorkerProfile({
      displayName: "Phạm Trigger Offboarding",
      phone: phoneTrg,
      cccd: "079200090103",
    });
    const eTrgNull = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Phạm Trigger Offboarding",
      phone: phoneTrg,
      cccd: wTrgNull.cccd,
      workerId: wTrgNull.workerId,
      firstWorkDate: work40Ago,
      recruiterId: recHrpId,
      statusEvents: [
        { status: "ON", effectiveDate: work40Ago },
        { status: "OFF", effectiveDate: off5Ago, leaveReason: "Nghỉ việc tự nguyện" },
      ],
    });

    const { rows: [trgCycle] } = await db.query(
      `select c.care_cycle_id::text, c.target_project_id, c.target_industrial_park_id,
              c.assignment_origin, ls.raw_context
         from public.crm_lead_sources ls
         join public.crm_care_cycles c on c.care_cycle_id = ls.care_cycle_id
        where ls.offboarding_entry_id = $1::uuid`,
      [eTrgNull.entryId],
    );
    assert.ok(trgCycle, "automatic OFF trigger must open an offboarding care cycle");
    assert.equal(trgCycle.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
    assert.equal(trgCycle.target_project_id, null, "automatic OFF trigger must open cycle with target_project_id = NULL");
    assert.equal(trgCycle.target_industrial_park_id, null, "automatic OFF trigger must open cycle with target_industrial_park_id = NULL");
    assert.equal(trgCycle.raw_context.previous_project_id, "PROJ_P4_A");
    assert.equal(trgCycle.raw_context.old_project_id, "PROJ_P4_A");
  });

  it("10. (j) 3-Source Offboarding Routing (HRP_DIRECT / HRP_CTV / VENDOR) & Dedicated Vendor Offboarding Pool", async () => {
    const work45Ago = await addDaysVn(todayVn, -45);
    const off20Ago = await addDaysVn(todayVn, -20);
    const off2Ago = await addDaysVn(todayVn, -2);

    // Seed collaborator CTV and assign PM1 as active PM of PROJ_P4_A
    await db.query(
      `insert into public.collaborators (collaborator_id, display_name, active, version)
       values ('ctv_p4_01', 'CTV Đối Tác Bắc Ninh', true, 1)
       on conflict (collaborator_id) do update set display_name = excluded.display_name, active = true`,
    );
    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PROJ_P4_A', $1::uuid, '2026-01-01', true)
       on conflict do nothing`,
      [recPm1Id],
    );

    // Ensure auto_weighted_dispatch_enabled = false for deterministic reclaim checks in (1) and (2)
    await updatePolicy(actors.crmAdmin, {
      auto_assign_offboarding_to_recruiter: true,
      recruiter_offboarding_priority_days: 7,
      auto_weighted_dispatch_enabled: false,
      reason: "3-source test baseline",
    });

    // (1) PM X (pm1) manages PROJ_P4_A, HRP Recruiter Y (hrpRecruiter) recruited entry -> OFF assigns priority X1 days to Y (NOT PM X)
    const wDirect = await createWorkerProfile({ displayName: "Nguyễn HRP Direct", phone: "0981000101", cccd: "079200091001" });
    await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Nguyễn HRP Direct",
      phone: "0981000101",
      cccd: wDirect.cccd,
      workerId: wDirect.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recHrpId,
      providerType: "hrp",
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off2Ago, leaveReason: "Xin nghỉ việc gia đình" },
      ],
    });
    const { rows: [cDirect] } = await db.query(
      `select c.care_cycle_id::text, c.queue_state, c.assigned_app_user_id::text, c.assignment_origin,
              c.offboarding_origin_kind, extract(epoch from (c.priority_reclaim_due_at - c.assigned_at)) / 86400.0 as priority_days,
              ls.raw_context
         from public.crm_care_cycles c
         join public.crm_contacts ct on ct.contact_id = c.contact_id
         join public.crm_lead_sources ls on ls.care_cycle_id = c.care_cycle_id
        where ct.worker_id = $1::uuid`,
      [wDirect.workerId],
    );
    assert.equal(cDirect.queue_state, "ASSIGNED");
    assert.equal(cDirect.assigned_app_user_id, actors.hrpRecruiter.app, "HRP_DIRECT OFF must assign to original recruiter Y, NOT PM X");
    assert.notEqual(cDirect.assigned_app_user_id, actors.pm1.app);
    assert.equal(cDirect.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
    assert.equal(cDirect.offboarding_origin_kind, "HRP_DIRECT");
    assert.ok(Math.abs(Number(cDirect.priority_days) - 7) < 0.05);
    assert.equal(cDirect.raw_context.provider_type, "hrp");
    assert.equal(cDirect.raw_context.offboarding_origin_kind, "HRP_DIRECT");
    assert.equal(cDirect.raw_context.collaborator_id ?? null, null);

    // (2) CTV entry (collaborator_id + recruiter_id = Y) -> priority X1 days to Y with offboarding_origin_kind = 'HRP_CTV' + collaborator metadata -> expired reclaim returns to general QUEUED
    const wCtv = await createWorkerProfile({ displayName: "Trần HRP CTV", phone: "0981000102", cccd: "079200091002" });
    await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Trần HRP CTV",
      phone: "0981000102",
      cccd: wCtv.cccd,
      workerId: wCtv.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recHrpId,
      providerType: "hrp",
      collaboratorId: "ctv_p4_01",
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off2Ago, leaveReason: "Về quê chăm con" },
      ],
    });
    const { rows: [cCtv] } = await db.query(
      `select c.care_cycle_id::text, c.queue_state, c.assigned_app_user_id::text, c.assignment_origin,
              c.offboarding_origin_kind, extract(epoch from (c.priority_reclaim_due_at - c.assigned_at)) / 86400.0 as priority_days,
              ls.raw_context
         from public.crm_care_cycles c
         join public.crm_contacts ct on ct.contact_id = c.contact_id
         join public.crm_lead_sources ls on ls.care_cycle_id = c.care_cycle_id
        where ct.worker_id = $1::uuid`,
      [wCtv.workerId],
    );
    assert.equal(cCtv.queue_state, "ASSIGNED");
    assert.equal(cCtv.assigned_app_user_id, actors.hrpRecruiter.app);
    assert.equal(cCtv.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
    assert.equal(cCtv.offboarding_origin_kind, "HRP_CTV");
    assert.ok(Math.abs(Number(cCtv.priority_days) - 7) < 0.05);
    assert.equal(cCtv.raw_context.provider_type, "hrp");
    assert.equal(cCtv.raw_context.offboarding_origin_kind, "HRP_CTV");
    assert.equal(cCtv.raw_context.collaborator_id, "ctv_p4_01");
    assert.equal(cCtv.raw_context.collaborator_name, "CTV Đối Tác Bắc Ninh");

    const ctvDetail = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.hrpRecruiter.auth, actors.hrpRecruiter.app, cCtv.care_cycle_id],
      CASTS.cycleDetail,
    );
    assert.equal(ctvDetail.cycle.offboarding_origin_kind, "HRP_CTV");
    assert.equal(ctvDetail.cycle.offboarding_partner_name, "CTV Đối Tác Bắc Ninh");

    const recToday = await rpcOn(
      db,
      "crm_get_today_workspace_v1",
      [actors.hrpRecruiter.auth, actors.hrpRecruiter.app],
      CASTS.todayWorkspace,
    );
    const dueCtv = recToday.due_cycles.find((d) => d.care_cycle_id === cCtv.care_cycle_id);
    assert.ok(dueCtv);
    assert.equal(dueCtv.offboarding_origin_kind, "HRP_CTV");
    assert.equal(dueCtv.offboarding_partner_name, "CTV Đối Tác Bắc Ninh");

    // Expire CTV priority and reclaim -> returns to general QUEUED preserving offboarding_origin_kind = 'HRP_CTV'
    await db.query(
      "update public.crm_care_cycles set priority_reclaim_due_at = now() - interval '5 minutes' where care_cycle_id = $1::uuid",
      [cCtv.care_cycle_id],
    );
    const reclaimCtv = await rpcOn(db, "crm_reclaim_expired_priority_cycles_internal_v1", [100], CASTS.reclaimInternal);
    assert.ok(reclaimCtv.reclaimed_cycle_ids.includes(cCtv.care_cycle_id));

    const agentQueueAfterReclaim = await rpcOn(
      db,
      "crm_list_care_cycles_v3",
      [
        actors.agent1.auth, actors.agent1.app, "QUEUED", null, null, null, null, null, null,
        null, false, false, false, 1, 100, null, null, "GENERAL",
      ],
      CASTS.listCyclesV3,
    );
    assert.equal(agentQueueAfterReclaim.pagination.total_count, 0, "MINE-only agent sees 0 QUEUED leads");

    const genQueueAfterReclaim = await rpcOn(
      db,
      "crm_list_care_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "QUEUED", null, null, null, null, null, null,
        null, false, false, false, 1, 100, null, null, "GENERAL",
      ],
      CASTS.listCyclesV3,
    );
    const ctvGenItem = genQueueAfterReclaim.items.find((it) => it.care_cycle_id === cCtv.care_cycle_id);
    assert.ok(ctvGenItem, "reclaimed HRP_CTV cycle must appear in Manager GENERAL QUEUED list");
    assert.equal(ctvGenItem.offboarding_origin_kind, "HRP_CTV");
    assert.equal(ctvGenItem.offboarding_partner_name, "CTV Đối Tác Bắc Ninh");

    // (3) Vendor entry (even with auto_weighted_dispatch_enabled = true) -> lands in QUEUED with offboarding_origin_kind = 'VENDOR',
    // isolated from general list/queued_available/general CLAIM/AUTO_DISPATCH_WEIGHTED.
    // Hotfix #4: VENDOR_OFFBOARDING pool & Vendor identity are strictly Manager/Admin-only; CRM_AGENT (both MKT & RECRUITER_OPERATIONS)
    // gets PT403 on VENDOR_OFFBOARDING list/claim & QUEUED Vendor detail, sees zero Vendor rows/counts, and sees redacted neutral OFFBOARDING
    // after explicit Manager/Admin ASSIGN (while HRP_DIRECT/HRP_CTV remain unredacted).
    // Migration #352: with active Telesales + auto_weighted_dispatch_enabled = true, Vendor OFF flows to Telesale.
    // Clear Telesale pool here so this sub-test specifically verifies QUEUED VENDOR_OFFBOARDING pool isolation!
    await setDispatchPool(actors.crmAdmin, new Map());
    // Disable Migration #351 Vendor->PM auto-assign here so this sub-test specifically verifies
    // QUEUED VENDOR_OFFBOARDING pool isolation & Manager-only locks even when weighted auto-dispatch is ON.
    const polBeforeVendIso = (
      await rpcOn(db, "crm_get_policy_and_presets_v1", [actors.crmAdmin.auth, actors.crmAdmin.app], CASTS.getPolicy)
    ).policy;
    await rpcOn(
      db,
      "crm_update_policy_settings_v2",
      [
        actors.crmAdmin.auth, actors.crmAdmin.app, polBeforeVendIso.version,
        polBeforeVendIso.lead_protection_window_days,
        polBeforeVendIso.appointment_protection_grace_days,
        polBeforeVendIso.handoff_auto_match_days,
        polBeforeVendIso.unworked_reclaim_hours,
        polBeforeVendIso.default_offboarding_cooldown_days,
        polBeforeVendIso.recare_cooldown_after_closed_cycle_days,
        polBeforeVendIso.excluded_leave_reason_keywords,
        polBeforeVendIso.allow_agent_self_claim_queue,
        "Enable weighted dispatch & disable Vendor->PM auto-assign for Vendor pool isolation test",
        nextIdem("pol_vend_iso"),
        true, 7,
        polBeforeVendIso.auto_assign_web_lead_to_pm,
        polBeforeVendIso.web_lead_pm_priority_days,
        true,
        false, null, null,
      ],
      [
        "uuid", "uuid", "integer", "integer", "integer", "integer", "integer", "integer", "integer",
        "text[]", "boolean", "text", "text", "boolean", "integer", "boolean", "integer", "boolean",
        "boolean", "integer", "integer",
      ],
    );

    const vPhoneTrig = "0981000201";
    const wVendorTrig = await createWorkerProfile({ displayName: "Lê Vendor Trigger", phone: vPhoneTrig, cccd: "079200092001" });
    await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Lê Vendor Trigger",
      phone: vPhoneTrig,
      cccd: wVendorTrig.cccd,
      workerId: wVendorTrig.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recVendorId,
      providerType: "vendor",
      vendorId: "p4_vnd",
      entryTeamId: sysVendorTeamId,
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off2Ago, leaveReason: "Nghỉ hết ca" },
      ],
    });
    const { rows: [cVendorTrig] } = await db.query(
      `select c.care_cycle_id::text, c.contact_id::text, c.queue_state, c.assigned_app_user_id, c.assignment_origin,
              c.priority_reclaim_due_at, c.offboarding_origin_kind, ls.raw_context
         from public.crm_care_cycles c
         join public.crm_contacts ct on ct.contact_id = c.contact_id
         join public.crm_lead_sources ls on ls.care_cycle_id = c.care_cycle_id
        where ct.worker_id = $1::uuid`,
      [wVendorTrig.workerId],
    );
    assert.equal(cVendorTrig.queue_state, "QUEUED", "VENDOR OFF trigger must land directly in QUEUED even when auto_weighted_dispatch_enabled = true");
    assert.equal(cVendorTrig.assigned_app_user_id, null);
    assert.equal(cVendorTrig.assignment_origin, null);
    assert.equal(cVendorTrig.priority_reclaim_due_at, null);
    assert.equal(cVendorTrig.offboarding_origin_kind, "VENDOR");
    assert.equal(cVendorTrig.raw_context.provider_type, "vendor");
    assert.equal(cVendorTrig.raw_context.offboarding_origin_kind, "VENDOR");
    assert.equal(cVendorTrig.raw_context.vendor_id, "p4_vnd");
    assert.equal(cVendorTrig.raw_context.vendor_name, "NCC Phase 4");

    // Also verify manual enqueue with assign_to_self=true on VENDOR still forces QUEUED
    const vPhoneEnq = "0981000202";
    const wVendorEnq = await createWorkerProfile({ displayName: "Phạm Vendor Enqueue", phone: vPhoneEnq, cccd: "079200092002" });
    const eVendorEnq = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Phạm Vendor Enqueue",
      phone: vPhoneEnq,
      cccd: wVendorEnq.cccd,
      workerId: wVendorEnq.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recVendorId,
      providerType: "vendor",
      vendorId: "p4_vnd",
      entryTeamId: sysVendorTeamId,
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off20Ago, leaveReason: "Xin nghỉ" },
      ],
      disableOffboardingAutoTrigger: true,
    });
    await expectRpcError(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [
        actors.agent1.auth, actors.agent1.app,
        [eVendorEnq.entryId], true, null, null, null, nextIdem("enq_vendor_deny"),
      ],
      CASTS.enqueueOffboarding,
      "PT403",
    );
    const enqVendRes = await rpcOn(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [
        actors.manager.auth, actors.manager.app,
        [eVendorEnq.entryId], true, null, null, null, nextIdem("enq_vendor_self"),
      ],
      CASTS.enqueueOffboarding,
    );
    assert.equal(enqVendRes.enqueued_count, 1);
    assert.equal(enqVendRes.enqueued[0].queue_state, "QUEUED", "VENDOR enqueue must force QUEUED even with assign_to_self=true");
    assert.equal(enqVendRes.enqueued[0].assigned_app_user_id, null);
    assert.equal(enqVendRes.enqueued[0].offboarding_origin_kind, "VENDOR");
    const cVendorEnqId = enqVendRes.enqueued[0].care_cycle_id;

    // Invalid pool_bucket rejected with PT400
    await expectRpcError(
      db,
      "crm_list_care_cycles_v3",
      [
        actors.agent1.auth, actors.agent1.app, "QUEUED", null, null, null, null, null, null,
        null, false, false, false, 1, 20, null, null, "BAD_BUCKET",
      ],
      CASTS.listCyclesV3,
      "PT400",
    );
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v2",
      [
        actors.agent1.auth, actors.agent1.app, "CLAIM", [cVendorTrig.care_cycle_id], null, null, null, nextIdem("bad_bucket_claim"), "BAD_BUCKET",
      ],
      CASTS.assignClaimV2,
      "PT400",
    );

    // Enrich cVendorEnqId raw_context with all vendor metadata keys + realistic partner name to prove full stripping for CRM_AGENT
    await db.query(
      `update public.crm_lead_sources
          set raw_context = raw_context || jsonb_build_object(
            'vendor_code', 'VD_MH',
            'vendor_display_name', 'VD Mạnh Hải',
            'offboarding_partner_name', 'VD Mạnh Hải'
          )
        where care_cycle_id = $1::uuid`,
      [cVendorEnqId],
    );

    // Seed an NVTD CRM_AGENT via RECRUITER_OPERATIONS system group (Hotfix #3 grant, NOT in P4_AGENT_GRP)
    const { rows: [recOpsGrp] } = await db.query(
      `select group_id::text
         from public.authz_user_groups
        where code = 'RECRUITER_OPERATIONS'
          and active = true
          and team_id is null
        limit 1`,
    );
    assert.ok(recOpsGrp?.group_id, "RECRUITER_OPERATIONS group must exist");
    const recOpsAgent = await seedUser("p4.recops.hf4", "NVTD RecOps HF4", { deptKey: "RECRUITMENT" });
    await assignUserToGroup(recOpsAgent, recOpsGrp.group_id);

    // Seed a dedicated non-Vendor QUEUED lead to verify atomic rollback on mixed-array CLAIM with a Vendor cycle
    const genAtomicLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.manager.auth, actors.manager.app, "Võ General Atomic HF4", "0981000299",
        "FACEBOOK", null, "PROJ_P4_A", parkId, provinceId, "Quế Võ",
        "Non-vendor queued lead for atomic claim check", 1996, "Nam", false, false, nextIdem("hf4_gen_atomic"),
      ],
      CASTS.createManual,
    );
    assert.equal(genAtomicLead.queue_state, "QUEUED");

    // Seed Zalo OA conversations on BOTH QUEUED Vendor (cVendorTrig) and non-Vendor NULL-origin (genAtomicLead)
    // while keeping cVendorEnqId with ZERO conversations to cover all Inbox bypass paths (#1004/#1005)
    const { rows: [cVendorEnqRow] } = await db.query(
      "select contact_id::text from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [cVendorEnqId],
    );
    const cVendorEnqContactId = cVendorEnqRow.contact_id;
    const vendConv = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_hf4_vend_1", "INBOUND_CUSTOMER", "TEXT", "z_hf4_vend_in_1",
        `Em hỏi việc ạ, số em ${vPhoneTrig}`, "{}", "Lê Vendor Trigger", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(vendConv.care_cycle_id, cVendorTrig.care_cycle_id);
    const genConv = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_hf4_gen_1", "INBOUND_CUSTOMER", "TEXT", "z_hf4_gen_in_1",
        "Em tìm việc KCN Quế Võ, số em 0981000299", "{}", "Võ General Atomic HF4", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(genConv.care_cycle_id, genAtomicLead.care_cycle_id);

    // Manager & Admin full visibility on VENDOR_OFFBOARDING pool, counts, detail, and raw_context
    for (const [label, mgrActor] of [["manager", actors.manager], ["crmAdmin", actors.crmAdmin]]) {
      const mgrGen = await rpcOn(
        db,
        "crm_list_care_cycles_v3",
        [
          mgrActor.auth, mgrActor.app, "QUEUED", null, null, null, null, null, null,
          null, false, false, false, 1, 100, null, null, "GENERAL",
        ],
        CASTS.listCyclesV3,
      );
      assert.equal(mgrGen.items.some((it) => it.care_cycle_id === cVendorTrig.care_cycle_id), false, `${label}: VENDOR must not appear in GENERAL QUEUED`);
      assert.equal(mgrGen.items.some((it) => it.care_cycle_id === cVendorEnqId), false);
      assert.ok(mgrGen.pool_counts.vendor_offboarding_queued >= 2, `${label} must see exact vendor_offboarding_queued >= 2`);

      const mgrVend = await rpcOn(
        db,
        "crm_list_care_cycles_v3",
        [
          mgrActor.auth, mgrActor.app, "QUEUED", null, null, null, null, null, null,
          null, false, false, false, 1, 100, null, null, "VENDOR_OFFBOARDING",
        ],
        CASTS.listCyclesV3,
      );
      const vendItemMgr = mgrVend.items.find((it) => it.care_cycle_id === cVendorTrig.care_cycle_id);
      assert.ok(vendItemMgr, `${label} must see VENDOR lead in VENDOR_OFFBOARDING pool`);
      assert.equal(vendItemMgr.offboarding_origin_kind, "VENDOR");
      assert.equal(vendItemMgr.offboarding_partner_name, "NCC Phase 4");
      assert.equal(vendItemMgr.phone_masked, false);
      assert.equal(vendItemMgr.primary_phone, vPhoneTrig);

      const mgrDetail = await rpcOn(
        db,
        "crm_get_care_cycle_detail_v1",
        [mgrActor.auth, mgrActor.app, cVendorEnqId],
        CASTS.cycleDetail,
      );
      assert.equal(mgrDetail.cycle.offboarding_origin_kind, "VENDOR");
      assert.equal(mgrDetail.cycle.offboarding_partner_name, "NCC Phase 4");
      assert.equal(mgrDetail.lead_sources[0].raw_context.vendor_id, "p4_vnd");
      assert.equal(mgrDetail.lead_sources[0].raw_context.vendor_name, "NCC Phase 4");
      assert.equal(mgrDetail.lead_sources[0].raw_context.vendor_display_name, "VD Mạnh Hải");

      const mgrToday = await rpcOn(
        db,
        "crm_get_today_workspace_v1",
        [mgrActor.auth, mgrActor.app],
        CASTS.todayWorkspace,
      );
      assert.equal(mgrToday.counts.common_pool_queued, mgrGen.pool_counts.common_pool_queued);
      assert.equal(mgrToday.counts.queued_available, mgrGen.pool_counts.common_pool_queued);
      assert.equal(mgrToday.counts.vendor_queued_available, mgrGen.pool_counts.vendor_offboarding_queued);

      // Manager & Admin still see QUEUED Vendor conversations & 0-conversation threads via Inbox RPCs
      const mgrConvs = await rpcOn(
        db,
        "crm_list_conversations_v1",
        [mgrActor.auth, mgrActor.app, "CLAIMABLE_QUEUE", null, null, false, null, 1, 100],
        CASTS.listConvs,
      );
      assert.equal(
        mgrConvs.items.some((it) => it.conversation_id === vendConv.conversation_id),
        true,
        `${label} must still see QUEUED Vendor conversation in CLAIMABLE_QUEUE`,
      );
      const mgrZeroConvThread = await rpcOn(
        db,
        "crm_get_conversation_thread_v1",
        [mgrActor.auth, mgrActor.app, null, cVendorEnqId, null, 60],
        CASTS.getThread,
      );
      assert.equal(mgrZeroConvThread.cycle?.care_cycle_id, cVendorEnqId);
    }

    // Hotfix #4: Both MKT CRM_AGENT and NVTD RECRUITER_OPERATIONS CRM_AGENT are strictly blocked from VENDOR_OFFBOARDING
    const FORBIDDEN_VENDOR_RAW_KEYS = [
      "vendor_id",
      "vendor_name",
      "vendor_code",
      "vendor_display_name",
      "provider_type",
      "offboarding_origin_kind",
      "offboarding_partner_name",
    ];
    for (const [label, agentActor] of [["mktAgent", actors.agent1], ["recOpsAgent", recOpsAgent]]) {
      // List v3 VENDOR_OFFBOARDING -> PT403 CRM_FORBIDDEN
      await expectRpcError(
        db,
        "crm_list_care_cycles_v3",
        [
          agentActor.auth, agentActor.app, "QUEUED", null, null, null, null, null, null,
          null, false, false, false, 1, 100, null, null, "VENDOR_OFFBOARDING",
        ],
        CASTS.listCyclesV3,
        "PT403",
        /CRM_FORBIDDEN/,
      );

      // List v3 GENERAL & ALL -> MINE-only: pool_counts all 0, 0 QUEUED rows (neither non-Vendor nor Vendor)
      for (const bucket of ["GENERAL", "ALL"]) {
        const listRes = await rpcOn(
          db,
          "crm_list_care_cycles_v3",
          [
            agentActor.auth, agentActor.app, null, null, null, null, null, null, null,
            null, false, false, false, 1, 100, null, null, bucket,
          ],
          CASTS.listCyclesV3,
        );
        assert.equal(listRes.pool_counts.vendor_offboarding_queued, 0, `${label}/${bucket}: vendor_offboarding_queued must be 0`);
        assert.equal(listRes.pool_counts.general_queued, 0, `${label}/${bucket}: general_queued must be 0 for non-manager`);
        assert.equal(listRes.pool_counts.common_pool_queued, 0, `${label}/${bucket}: common_pool_queued must be 0 for non-manager`);
        assert.equal(listRes.items.some((it) => it.care_cycle_id === genAtomicLead.care_cycle_id), false, `${label}/${bucket}: MINE-only hides QUEUED leads`);
        assert.equal(listRes.items.some((it) => it.care_cycle_id === cVendorTrig.care_cycle_id), false, `${label}/${bucket}: QUEUED Vendor must be hidden`);
        assert.equal(listRes.items.some((it) => it.care_cycle_id === cVendorEnqId), false);
      }

      // Search discovery blocked across v3 (GENERAL & ALL), v2, and v1 (by last4, full phone, and name)
      for (const term of ["0201", vPhoneTrig, "Lê Vendor Trigger"]) {
        for (const bucket of ["GENERAL", "ALL"]) {
          const searchV3 = await rpcOn(
            db,
            "crm_list_care_cycles_v3",
            [
              agentActor.auth, agentActor.app, null, null, null, null, null, null, null,
              term, false, false, false, 1, 50, null, null, bucket,
            ],
            CASTS.listCyclesV3,
          );
          assert.equal(searchV3.pool_counts.vendor_offboarding_queued, 0);
          assert.equal(searchV3.items.some((it) => it.care_cycle_id === cVendorTrig.care_cycle_id), false, `${label} search '${term}' (${bucket}) must not leak QUEUED Vendor`);
        }
        const searchV2 = await rpcOn(
          db,
          "crm_list_care_cycles_v2",
          [
            agentActor.auth, agentActor.app, null, null, null, null, null, null, null,
            term, false, false, false, 1, 50, null, null,
          ],
          CASTS.listCyclesV2,
        );
        assert.equal(searchV2.pool_counts.vendor_offboarding_queued, 0);
        assert.equal(searchV2.items.some((it) => it.care_cycle_id === cVendorTrig.care_cycle_id), false, `${label} v2 search '${term}' must not leak QUEUED Vendor`);

        const searchV1 = await rpcOn(
          db,
          "crm_list_care_cycles_v1",
          [
            agentActor.auth, agentActor.app, null, null, null, null, null, null, null,
            term, false, false, false, 1, 50,
          ],
          CASTS.listCyclesV1,
        );
        assert.equal(searchV1.pool_counts.vendor_offboarding_queued, 0);
        assert.equal(searchV1.items.some((it) => it.care_cycle_id === cVendorTrig.care_cycle_id), false, `${label} v1 search '${term}' must not leak QUEUED Vendor`);
      }

      // Detail on QUEUED Vendor cycle -> PT403 CRM_FORBIDDEN
      await expectRpcError(
        db,
        "crm_get_care_cycle_detail_v1",
        [agentActor.auth, agentActor.app, cVendorTrig.care_cycle_id],
        CASTS.cycleDetail,
        "PT403",
        /CRM_FORBIDDEN/,
      );

      // Today workspace -> all pool counts 0 for non-managers (MINE-only)
      const todayAgent = await rpcOn(
        db,
        "crm_get_today_workspace_v1",
        [agentActor.auth, agentActor.app],
        CASTS.todayWorkspace,
      );
      assert.equal(todayAgent.counts.vendor_queued_available, 0, `${label}: vendor_queued_available must be 0`);
      assert.equal(todayAgent.counts.queued_available, 0, `${label}: queued_available must be 0 for non-manager`);
      assert.equal(todayAgent.counts.common_pool_queued, 0, `${label}: common_pool_queued must be 0 for non-manager`);

      // CLAIM with VENDOR_OFFBOARDING (explicit & auto-pull) -> PT403 CRM_FORBIDDEN
      await expectRpcError(
        db,
        "crm_assign_or_claim_cycles_v2",
        [
          agentActor.auth, agentActor.app, "CLAIM",
          [cVendorTrig.care_cycle_id], null, null, null, nextIdem(`claim_vend_bkt_${label}`), "VENDOR_OFFBOARDING",
        ],
        CASTS.assignClaimV2,
        "PT403",
        /CRM_FORBIDDEN/,
      );
      await expectRpcError(
        db,
        "crm_assign_or_claim_cycles_v2",
        [
          agentActor.auth, agentActor.app, "CLAIM",
          null, null, 2, null, nextIdem(`claim_vend_auto_${label}`), "VENDOR_OFFBOARDING",
        ],
        CASTS.assignClaimV2,
        "PT403",
        /CRM_FORBIDDEN/,
      );

      // Mixed-array CLAIM (non-Vendor + QUEUED Vendor) on BOTH v2 & v1 -> PT403 CRM_FORBIDDEN & atomic rollback (non-Vendor stays QUEUED)
      await expectRpcError(
        db,
        "crm_assign_or_claim_cycles_v2",
        [
          agentActor.auth, agentActor.app, "CLAIM",
          [genAtomicLead.care_cycle_id, cVendorTrig.care_cycle_id], null, null, null,
          nextIdem(`claim_mix_v2_${label}`), "GENERAL",
        ],
        CASTS.assignClaimV2,
        "PT403",
        /CRM_FORBIDDEN/,
      );
      await expectRpcError(
        db,
        "crm_assign_or_claim_cycles_v1",
        [
          agentActor.auth, agentActor.app, "CLAIM",
          [genAtomicLead.care_cycle_id, cVendorTrig.care_cycle_id], null, null, null,
          nextIdem(`claim_mix_v1_${label}`),
        ],
        CASTS.assignClaim,
        "PT403",
        /CRM_FORBIDDEN/,
      );
      const { rows: [atomicCheck] } = await db.query(
        "select queue_state, assigned_app_user_id from public.crm_care_cycles where care_cycle_id = $1::uuid",
        [genAtomicLead.care_cycle_id],
      );
      assert.equal(atomicCheck.queue_state, "QUEUED", `${label}: mixed-array rejection must leave non-Vendor cycle QUEUED`);
      assert.equal(atomicCheck.assigned_app_user_id, null);

      // Inbox Vendor bypass locks (#1004/#1005): 0-conversation thread, existing conversation thread/list, & explicit conversation CLAIM
      await expectRpcError(
        db,
        "crm_get_conversation_thread_v1",
        [agentActor.auth, agentActor.app, null, cVendorEnqId, null, 60],
        CASTS.getThread,
        "PT403",
        /CRM_FORBIDDEN/,
      );
      await expectRpcError(
        db,
        "crm_get_conversation_thread_v1",
        [agentActor.auth, agentActor.app, null, null, cVendorEnqContactId, 60],
        CASTS.getThread,
        "PT403",
        /CRM_FORBIDDEN/,
      );
      for (const [convId, cycId, ctId] of [
        [vendConv.conversation_id, null, null],
        [null, cVendorTrig.care_cycle_id, null],
        [null, null, cVendorTrig.contact_id],
      ]) {
        await expectRpcError(
          db,
          "crm_get_conversation_thread_v1",
          [agentActor.auth, agentActor.app, convId, cycId, ctId, 60],
          CASTS.getThread,
          "PT403",
          /CRM_FORBIDDEN/,
        );
      }
      for (const bucket of ["CLAIMABLE_QUEUE", "MY_ASSIGNED"]) {
        const convList = await rpcOn(
          db,
          "crm_list_conversations_v1",
          [agentActor.auth, agentActor.app, bucket, null, null, false, null, 1, 100],
          CASTS.listConvs,
        );
        assert.equal(
          convList.items.some((it) => it.conversation_id === vendConv.conversation_id),
          false,
          `${label}/${bucket}: QUEUED Vendor conversation must be hidden in inbox`,
        );
        if (bucket === "CLAIMABLE_QUEUE") {
          assert.deepEqual(convList.items, [], `${label}/${bucket}: MINE-only returns empty CLAIMABLE_QUEUE`);
          assert.equal(convList.bucket_counts.claimable_queue, 0);
        }
      }
      await expectRpcError(
        db,
        "crm_assign_or_claim_conversation_v1",
        [agentActor.auth, agentActor.app, "CLAIM", vendConv.conversation_id, null, null, nextIdem(`inb_vend_claim_${label}`)],
        CASTS.assignConv,
        "PT403",
        /CRM_FORBIDDEN/,
      );
    }

    // Unified Pool: Auto-pull CLAIM (p_care_cycle_ids => null) & inbox CLAIM are strictly PT403 for all CRM_AGENTs
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v2",
      [actors.agent1.auth, actors.agent1.app, "CLAIM", null, null, 20, null, nextIdem("auto_pull_v2"), "GENERAL"],
      CASTS.assignClaimV2,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v1",
      [recOpsAgent.auth, recOpsAgent.app, "CLAIM", null, null, 20, null, nextIdem("auto_pull_v1")],
      CASTS.assignClaim,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    for (const [label, agentActor] of [["mktAgent", actors.agent1], ["recOpsAgent", recOpsAgent]]) {
      await expectRpcError(
        db,
        "crm_assign_or_claim_conversation_v1",
        [agentActor.auth, agentActor.app, "CLAIM", null, null, null, nextIdem(`inb_auto_${label}`)],
        CASTS.assignConv,
        "PT403",
        /CRM_FORBIDDEN/,
      );
    }
    const { rows: [vendAfterInboxAuto] } = await db.query(
      "select queue_state, assigned_app_user_id from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [cVendorTrig.care_cycle_id],
    );
    assert.equal(vendAfterInboxAuto.queue_state, "QUEUED");
    assert.equal(vendAfterInboxAuto.assigned_app_user_id, null);

    // AUTO_DISPATCH_WEIGHTED (explicit + pool) must NEVER touch VENDOR leads
    const weightedBlocked = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v2",
      [
        actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED",
        [cVendorTrig.care_cycle_id, cVendorEnqId], null, null, "Attempt weighted on vendor", nextIdem("w_vend_block"), "GENERAL",
      ],
      CASTS.assignClaimV2,
    );
    assert.equal(weightedBlocked.affected_count, 0);
    assert.deepEqual(
      weightedBlocked.skipped_cycle_ids.sort(),
      [cVendorTrig.care_cycle_id, cVendorEnqId].sort(),
    );

    const weightedPool = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v2",
      [
        actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED",
        null, null, 50, "Pool weighted dispatch", nextIdem("w_pool_skip_vend"), "GENERAL",
      ],
      CASTS.assignClaimV2,
    );
    assert.equal(weightedPool.affected_cycle_ids.includes(cVendorTrig.care_cycle_id), false);
    assert.equal(weightedPool.affected_cycle_ids.includes(cVendorEnqId), false);

    // Manager & Admin explicit ASSIGN of Vendor cycles to MKT agent1 and NVTD recOpsAgent succeeds
    const mgrAssignVend = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v2",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN",
        [cVendorTrig.care_cycle_id], actors.agent1.app, null, "QL giao lead vendor cho MKT Agent 1", nextIdem("mgr_assign_vend_1"), "VENDOR_OFFBOARDING",
      ],
      CASTS.assignClaimV2,
    );
    assert.equal(mgrAssignVend.affected_count, 1);

    // Once assigned by Manager, agent1 can access the linked Inbox thread cleanly
    const assignedVendThread = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent1.auth, actors.agent1.app, vendConv.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.equal(assignedVendThread.cycle?.care_cycle_id, cVendorTrig.care_cycle_id);

    const admAssignVend = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v2",
      [
        actors.crmAdmin.auth, actors.crmAdmin.app, "ASSIGN",
        [cVendorEnqId], recOpsAgent.app, null, "Admin giao lead vendor cho NVTD RecOps", nextIdem("adm_assign_vend_2"), "VENDOR_OFFBOARDING",
      ],
      CASTS.assignClaimV2,
    );
    assert.equal(admAssignVend.affected_count, 1);

    // Assigned Vendor cycles visible to CRM_AGENT with neutral channel & ZERO vendor identity / raw_context leaks
    for (const [label, agentActor, cycleId, expectedPhone, expectedChannel] of [
      ["mktAgent", actors.agent1, cVendorTrig.care_cycle_id, vPhoneTrig, "ZALO_OA"],
      ["recOpsAgent", recOpsAgent, cVendorEnqId, vPhoneEnq, "OFFBOARDING"],
    ]) {
      const assignedList = await rpcOn(
        db,
        "crm_list_care_cycles_v3",
        [
          agentActor.auth, agentActor.app, "ASSIGNED", null, null, agentActor.app, null, null, null,
          null, false, false, false, 1, 100, null, null, "GENERAL",
        ],
        CASTS.listCyclesV3,
      );
      const listItem = assignedList.items.find((it) => it.care_cycle_id === cycleId);
      assert.ok(listItem, `${label}: assigned Vendor cycle must appear in ASSIGNED list`);
      assert.equal(listItem.phone_masked, false);
      assert.equal(listItem.primary_phone, expectedPhone);
      assert.equal(listItem.latest_source_channel, expectedChannel);
      assert.equal(listItem.offboarding_origin_kind, null, `${label}: list must redact offboarding_origin_kind`);
      assert.equal(listItem.offboarding_partner_name, null, `${label}: list must redact offboarding_partner_name`);

      const detail = await rpcOn(
        db,
        "crm_get_care_cycle_detail_v1",
        [agentActor.auth, agentActor.app, cycleId],
        CASTS.cycleDetail,
      );
      assert.equal(detail.cycle.phone_masked, false);
      assert.equal(detail.phones[0].phone_normalized, expectedPhone);
      assert.equal(detail.cycle.latest_source_channel, expectedChannel);
      assert.equal(detail.cycle.offboarding_origin_kind, null, `${label}: detail must redact offboarding_origin_kind`);
      assert.equal(detail.cycle.offboarding_partner_name, null, `${label}: detail must redact offboarding_partner_name`);
      assert.ok(detail.lead_sources.some((ls) => ls.source_channel === "OFFBOARDING"));
      for (const ls of detail.lead_sources) {
        const ctx = ls.raw_context ?? {};
        for (const forbiddenKey of FORBIDDEN_VENDOR_RAW_KEYS) {
          assert.equal(
            Object.prototype.hasOwnProperty.call(ctx, forbiddenKey),
            false,
            `${label}: lead_sources[].raw_context must strip ${forbiddenKey}`,
          );
        }
      }
      const detailSerialized = JSON.stringify(detail);
      assert.equal(detailSerialized.includes("NCC Phase 4"), false, `${label}: detail must not leak NCC Phase 4`);
      assert.equal(detailSerialized.includes("VD Mạnh Hải"), false, `${label}: detail must not leak VD Mạnh Hải`);

      const today = await rpcOn(
        db,
        "crm_get_today_workspace_v1",
        [agentActor.auth, agentActor.app],
        CASTS.todayWorkspace,
      );
      const dueItem = today.due_cycles.find((d) => d.care_cycle_id === cycleId);
      assert.ok(dueItem, `${label}: assigned Vendor cycle must appear in today due_cycles`);
      assert.equal(dueItem.offboarding_origin_kind, null, `${label}: today due_cycles must redact offboarding_origin_kind`);
      assert.equal(dueItem.offboarding_partner_name, null, `${label}: today due_cycles must redact offboarding_partner_name`);
      assert.equal(JSON.stringify(dueItem).includes("NCC Phase 4"), false);
      assert.equal(JSON.stringify(dueItem).includes("VD Mạnh Hải"), false);
    }

    // Manager & Admin still see full Vendor identity & raw_context on an assigned Vendor cycle
    for (const [label, mgrActor] of [["manager", actors.manager], ["crmAdmin", actors.crmAdmin]]) {
      const mgrAssignedDetail = await rpcOn(
        db,
        "crm_get_care_cycle_detail_v1",
        [mgrActor.auth, mgrActor.app, cVendorEnqId],
        CASTS.cycleDetail,
      );
      assert.equal(mgrAssignedDetail.cycle.offboarding_origin_kind, "VENDOR", `${label} retains VENDOR origin`);
      assert.equal(mgrAssignedDetail.cycle.offboarding_partner_name, "NCC Phase 4", `${label} retains partner name`);
      assert.equal(mgrAssignedDetail.lead_sources[0].raw_context.vendor_id, "p4_vnd");
      assert.equal(mgrAssignedDetail.lead_sources[0].raw_context.vendor_name, "NCC Phase 4");
      assert.equal(mgrAssignedDetail.lead_sources[0].raw_context.vendor_display_name, "VD Mạnh Hải");
    }

    // Verify HRP_DIRECT & HRP_CTV assigned to CRM_AGENT remain completely UNREDACTED across list/detail/today
    const directList = await rpcOn(
      db,
      "crm_list_care_cycles_v3",
      [
        actors.hrpRecruiter.auth, actors.hrpRecruiter.app, "ASSIGNED", null, null, actors.hrpRecruiter.app, null, null, null,
        null, false, false, false, 1, 100, null, null, "GENERAL",
      ],
      CASTS.listCyclesV3,
    );
    const directItem = directList.items.find((it) => it.care_cycle_id === cDirect.care_cycle_id);
    assert.equal(directItem?.offboarding_origin_kind, "HRP_DIRECT");
    const directDetail = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.hrpRecruiter.auth, actors.hrpRecruiter.app, cDirect.care_cycle_id],
      CASTS.cycleDetail,
    );
    assert.equal(directDetail.cycle.offboarding_origin_kind, "HRP_DIRECT");
    assert.equal(directDetail.lead_sources[0].raw_context.offboarding_origin_kind, "HRP_DIRECT");
    assert.equal(directDetail.lead_sources[0].raw_context.provider_type, "hrp");
    const directToday = await rpcOn(
      db,
      "crm_get_today_workspace_v1",
      [actors.hrpRecruiter.auth, actors.hrpRecruiter.app],
      CASTS.todayWorkspace,
    );
    assert.equal(
      directToday.due_cycles.find((d) => d.care_cycle_id === cDirect.care_cycle_id)?.offboarding_origin_kind,
      "HRP_DIRECT",
    );

    await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v2",
      [
        actors.manager.auth, actors.manager.app, "REASSIGN",
        [cCtv.care_cycle_id], actors.agent1.app, null, "Ensure HRP_CTV assigned to agent1", nextIdem("reassign_ctv_a1"), "GENERAL",
      ],
      CASTS.assignClaimV2,
    );
    const ctvListA1 = await rpcOn(
      db,
      "crm_list_care_cycles_v3",
      [
        actors.agent1.auth, actors.agent1.app, "ASSIGNED", null, null, actors.agent1.app, null, null, null,
        null, false, false, false, 1, 100, null, null, "GENERAL",
      ],
      CASTS.listCyclesV3,
    );
    const ctvItemA1 = ctvListA1.items.find((it) => it.care_cycle_id === cCtv.care_cycle_id);
    assert.equal(ctvItemA1?.offboarding_origin_kind, "HRP_CTV");
    assert.equal(ctvItemA1?.offboarding_partner_name, "CTV Đối Tác Bắc Ninh");
    const ctvDetailA1 = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.agent1.auth, actors.agent1.app, cCtv.care_cycle_id],
      CASTS.cycleDetail,
    );
    assert.equal(ctvDetailA1.cycle.offboarding_origin_kind, "HRP_CTV");
    assert.equal(ctvDetailA1.cycle.offboarding_partner_name, "CTV Đối Tác Bắc Ninh");
    assert.equal(ctvDetailA1.lead_sources[0].raw_context.offboarding_origin_kind, "HRP_CTV");
    assert.equal(ctvDetailA1.lead_sources[0].raw_context.collaborator_name, "CTV Đối Tác Bắc Ninh");
    const ctvTodayA1 = await rpcOn(
      db,
      "crm_get_today_workspace_v1",
      [actors.agent1.auth, actors.agent1.app],
      CASTS.todayWorkspace,
    );
    const dueCtvA1 = ctvTodayA1.due_cycles.find((d) => d.care_cycle_id === cCtv.care_cycle_id);
    assert.equal(dueCtvA1?.offboarding_origin_kind, "HRP_CTV");
    assert.equal(dueCtvA1?.offboarding_partner_name, "CTV Đối Tác Bắc Ninh");

    // RELEASE_TO_QUEUE on assigned VENDOR lead returns to QUEUED without auto_weighted_dispatch and re-locks from agent
    const vendRelease = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v2",
      [
        actors.agent1.auth, actors.agent1.app, "RELEASE_TO_QUEUE",
        [cVendorTrig.care_cycle_id], null, null, "Nhả về kho vendor", nextIdem("rel_vend"), "GENERAL",
      ],
      CASTS.assignClaimV2,
    );
    assert.equal(vendRelease.affected_count, 1);
    assert.equal(vendRelease.dispatched_count, 0, "RELEASE_TO_QUEUE on VENDOR must skip weighted auto-dispatch");
    const { rows: [cVendAfterRel] } = await db.query(
      "select queue_state, assigned_app_user_id from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [cVendorTrig.care_cycle_id],
    );
    assert.equal(cVendAfterRel.queue_state, "QUEUED");
    assert.equal(cVendAfterRel.assigned_app_user_id, null);
    await expectRpcError(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.agent1.auth, actors.agent1.app, cVendorTrig.care_cycle_id],
      CASTS.cycleDetail,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await expectRpcError(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent1.auth, actors.agent1.app, vendConv.conversation_id, null, null, 60],
      CASTS.getThread,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // (4) crm_list_offboarding_candidates_v2 filters cleanly by HRP_DIRECT / HRP_CTV / VENDOR / null
    const wCandDir = await createWorkerProfile({ displayName: "Đỗ Pool Direct", phone: "0981000301", cccd: "079200093001" });
    const eCandDir = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Đỗ Pool Direct",
      phone: "0981000301",
      cccd: wCandDir.cccd,
      workerId: wCandDir.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recHrpId,
      providerType: "hrp",
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off20Ago, leaveReason: "Hết hợp đồng" },
      ],
      disableOffboardingAutoTrigger: true,
    });
    const wCandCtv = await createWorkerProfile({ displayName: "Vũ Pool CTV", phone: "0981000302", cccd: "079200093002" });
    const eCandCtv = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Vũ Pool CTV",
      phone: "0981000302",
      cccd: wCandCtv.cccd,
      workerId: wCandCtv.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recHrpId,
      providerType: "hrp",
      collaboratorId: "ctv_p4_01",
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off20Ago, leaveReason: "Hết hợp đồng" },
      ],
      disableOffboardingAutoTrigger: true,
    });
    const wCandVend = await createWorkerProfile({ displayName: "Bùi Pool Vendor", phone: "0981000303", cccd: "079200093003" });
    const eCandVend = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Bùi Pool Vendor",
      phone: "0981000303",
      cccd: wCandVend.cccd,
      workerId: wCandVend.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recVendorId,
      providerType: "vendor",
      vendorId: "p4_vnd",
      entryTeamId: sysVendorTeamId,
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off20Ago, leaveReason: "Hết hợp đồng" },
      ],
      disableOffboardingAutoTrigger: true,
    });

    await expectRpcError(
      db,
      "crm_list_offboarding_candidates_v2",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 20, "INVALID_ORIGIN"],
      CASTS.listOffboardingV2,
      "PT400",
    );

    const listDir = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v2",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 50, "HRP_DIRECT"],
      CASTS.listOffboardingV2,
    );
    assert.ok(listDir.items.some((it) => it.entry_id === eCandDir.entryId));
    assert.ok(listDir.items.every((it) => it.offboarding_origin_kind === "HRP_DIRECT" && it.provider_type === "hrp"));

    const listCtv = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v2",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 50, "HRP_CTV"],
      CASTS.listOffboardingV2,
    );
    const ctvCand = listCtv.items.find((it) => it.entry_id === eCandCtv.entryId);
    assert.ok(ctvCand);
    assert.equal(ctvCand.offboarding_origin_kind, "HRP_CTV");
    assert.equal(ctvCand.provider_type, "hrp");
    assert.equal(ctvCand.collaborator_id, "ctv_p4_01");
    assert.equal(ctvCand.collaborator_name, "CTV Đối Tác Bắc Ninh");
    assert.ok(listCtv.items.every((it) => it.offboarding_origin_kind === "HRP_CTV"));

    const listVend = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v2",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 50, "VENDOR"],
      CASTS.listOffboardingV2,
    );
    const vendCand = listVend.items.find((it) => it.entry_id === eCandVend.entryId);
    assert.ok(vendCand);
    assert.equal(vendCand.offboarding_origin_kind, "VENDOR");
    assert.equal(vendCand.provider_type, "vendor");
    assert.equal(vendCand.vendor_id, "p4_vnd");
    assert.equal(vendCand.vendor_name, "NCC Phase 4");
    assert.ok(listVend.items.every((it) => it.offboarding_origin_kind === "VENDOR"));

    const listAll = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v2",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 50, null],
      CASTS.listOffboardingV2,
    );
    const allIds = new Set(listAll.items.map((it) => it.entry_id));
    assert.ok(allIds.has(eCandDir.entryId) && allIds.has(eCandCtv.entryId) && allIds.has(eCandVend.entryId));

    // (5) Hardened HRP membership guard & switched-recruiter historical CTV non-leak regression
    await updatePolicy(actors.crmAdmin, {
      auto_assign_offboarding_to_recruiter: true,
      recruiter_offboarding_priority_days: 7,
      auto_weighted_dispatch_enabled: false,
      reason: "Test hardened HRP membership guard",
    });

    const lostHrpActor = await seedUser("p4.losthrp", "NVTD Mất Quyền HRP", { deptKey: "RECRUITMENT" });
    await assignUserToGroup(lostHrpActor, agentGroupId);
    const recLostHrpId = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'NVTD Mất Quyền HRP', true)",
      [recLostHrpId],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
      [recLostHrpId],
    );
    await db.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
      [recLostHrpId, teamId],
    );
    await db.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
      [lostHrpActor.app, recLostHrpId],
    );

    const wLostHrp = await createWorkerProfile({ displayName: "Đặng HRP Hết Hiệu Lực", phone: "0981000401", cccd: "079200094001" });
    const eLostHrp = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Đặng HRP Hết Hiệu Lực",
      phone: "0981000401",
      cccd: wLostHrp.cccd,
      workerId: wLostHrp.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recLostHrpId,
      providerType: "hrp",
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
      ],
    });
    await db.query(
      "update public.recruiter_provider_memberships set is_current = false, valid_to = $2::date where recruiter_id = $1::uuid",
      [recLostHrpId, todayVn],
    );
    const lostReasonId = nextUuid();
    await db.query(
      "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'OFF after HRP membership ended')",
      [lostReasonId, OWNER.app],
    );
    await db.query(
      `insert into public.direct_entry_employment_status_events (
         entry_id, status, effective_date, leave_date, leave_reason_text,
         version, actor_user_id, reason_id
       ) values ($1::uuid, 'OFF', $2::date, $2::date, 'Xin nghỉ cá nhân', 2, $3::uuid, $4::uuid)`,
      [eLostHrp.entryId, off2Ago, OWNER.app, lostReasonId],
    );
    const { rows: [cLostHrp] } = await db.query(
      `select c.queue_state, c.assigned_app_user_id, c.assignment_origin, c.offboarding_origin_kind
         from public.crm_care_cycles c
         join public.crm_contacts ct on ct.contact_id = c.contact_id
        where ct.worker_id = $1::uuid`,
      [wLostHrp.workerId],
    );
    assert.equal(cLostHrp.queue_state, "QUEUED", "inactive HRP membership must NOT receive priority assignment");
    assert.equal(cLostHrp.assigned_app_user_id, null);
    assert.equal(cLostHrp.assignment_origin, null);
    assert.equal(cLostHrp.offboarding_origin_kind, "HRP_DIRECT");

    // Historical HRP CTV entry whose recruiter later switched to active Vendor -> vendor_name/vendor_id MUST remain null
    const recSwitchedToVendorId = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'NVTD Chuyển Vendor', true)",
      [recSwitchedToVendorId],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
      [recSwitchedToVendorId],
    );
    await db.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
      [recSwitchedToVendorId, teamId],
    );

    const wHistCtv = await createWorkerProfile({ displayName: "Ngô CTV Lịch Sử", phone: "0981000402", cccd: "079200094002" });
    const eHistCtv = await createSubmittedEntry({
      projectId: "PROJ_P4_A",
      displayName: "Ngô CTV Lịch Sử",
      phone: "0981000402",
      cccd: wHistCtv.cccd,
      workerId: wHistCtv.workerId,
      firstWorkDate: work45Ago,
      recruiterId: recSwitchedToVendorId,
      providerType: "hrp",
      collaboratorId: "ctv_p4_01",
      statusEvents: [
        { status: "ON", effectiveDate: work45Ago },
        { status: "OFF", effectiveDate: off20Ago, leaveReason: "Hết hợp đồng" },
      ],
      disableOffboardingAutoTrigger: true,
    });
    await db.query(
      "update public.recruiter_provider_memberships set is_current = false, valid_to = $2::date where recruiter_id = $1::uuid",
      [recSwitchedToVendorId, todayVn],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', 'p4_vnd', $2::date, true)",
      [recSwitchedToVendorId, todayVn],
    );
    const listHistCtv = await rpcOn(
      db,
      "crm_list_offboarding_candidates_v2",
      [actors.manager.auth, actors.manager.app, 14, 30, null, null, null, null, 1, 50, "HRP_CTV"],
      CASTS.listOffboardingV2,
    );
    const histCtvItem = listHistCtv.items.find((it) => it.entry_id === eHistCtv.entryId);
    assert.ok(histCtvItem, "historical HRP_CTV entry must appear under HRP_CTV filter");
    assert.equal(histCtvItem.offboarding_origin_kind, "HRP_CTV");
    assert.equal(histCtvItem.provider_type, "hrp");
    assert.equal(histCtvItem.collaborator_id, "ctv_p4_01");
    assert.equal(histCtvItem.collaborator_name, "CTV Đối Tác Bắc Ninh");
    assert.equal(histCtvItem.vendor_id, null, "switched-recruiter HRP_CTV candidate must have vendor_id = null");
    assert.equal(histCtvItem.vendor_name, null, "switched-recruiter HRP_CTV candidate must have vendor_name = null");
  });
});
