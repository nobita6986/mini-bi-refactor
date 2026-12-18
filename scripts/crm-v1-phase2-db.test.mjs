/**
 * CRM V1 Phase 2 — Real PostgreSQL 18 Integration & Concurrency Suite.
 *
 * Pure ESM (`node --test`). Covers:
 *   1. `crm_tags` (10 Vietnamese system seeds) & `crm_care_cycle_tags` (FORCE RLS,
 *      0 grants), `crm_list_tags_v1`, `crm_upsert_tag_v1` (OCC + idempotency + seed
 *      code immutability), and `crm_set_care_cycle_tags_v1` (SET/ADD/REMOVE + agent
 *      ownership enforcement).
 *   2. SQL phone masking (`09****1234`), `raw_context` phone scrubbing, `phone_masked`
 *      and `tags` / `worker_code` on `crm_list_care_cycles_v1`,
 *      `crm_list_care_cycles_v2`, and `crm_get_care_cycle_detail_v1`, PLUS strict
 *      blocking of middle-digit search oracle on `QUEUED` leads for non-managers.
 *   3. `crm_list_care_cycles_v2` `p_tag_ids` and all 7 `p_schedule_filter` modes
 *      (`OVERDUE`, `TODAY`, `TOMORROW`, `NEXT_7_DAYS`, `SCHEDULED`, `UNSCHEDULED`,
 *      `UNWORKED`) evaluated in `Asia/Ho_Chi_Minh`.
 *   4. Operational helper RPCs:
 *      - `crm_check_phone_live_v1` (existing CRM + protection + former worker, 0 CCCD, 0 notes)
 *      - `crm_convert_tier1_by_cccd_v1` (create 0-episode VERIFIED profile vs reuse,
 *        review-hold barrier, idempotency, and real PG18 concurrent CCCD race)
 *      - `crm_get_reference_catalogs_v1` (`crm_assignees` gated by `can_manage_crm`)
 *   5. Additive `crm_get_analytics_summary_v1` metrics (`funnel`, `by_mkt_staff`, `by_tag`,
 *      `converted_new_lead_count` vs `converted_recare_off_count`, strictly 0-PII).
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
  auth: "c2000000-0000-4000-8000-000000000001",
  app: "c2000000-0000-4000-8000-000000000002",
  email: "owner.crmp2@hrpartner.vn",
  name: "CRM Phase2 Owner",
};

let seq = 1;
const nextUuid = () => `c2100000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "crmp2") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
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

async function connect(port, database = "postgres", appName = "crm_p2_test") {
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
    await client.query("set local statement_timeout = '15s'");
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
  listTags: ["uuid", "uuid", "boolean"],
  upsertTag: ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "integer", "boolean", "text"],
  setCycleTags: ["uuid", "uuid", "uuid[]", "uuid[]", "text", "text"],
  listCyclesV1: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "boolean", "boolean", "boolean", "integer", "integer",
  ],
  listCyclesV2: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "boolean", "boolean", "boolean", "integer", "integer", "uuid[]", "text",
  ],
  cycleDetail: ["uuid", "uuid", "uuid"],
  checkPhoneLive: ["uuid", "uuid", "text"],
  convertTier1Cccd: [
    "uuid", "uuid", "uuid", "text", "text", "date", "text",
    "text", "text", "text", "text", "text",
  ],
  refCatalogs: ["uuid", "uuid"],
  todayWorkspace: ["uuid", "uuid"],
  analytics: ["uuid", "uuid", "date", "date", "text", "uuid", "text"],
  createManual: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text",
  ],
  ingestExternal: [
    "text", "text", "text", "text", "text", "text", "uuid",
    "uuid", "text", "text", "integer", "text", "text", "jsonb",
  ],
  assignClaim: ["uuid", "uuid", "text", "uuid[]", "uuid", "integer", "text", "text"],
  recordAttempt: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text", "boolean",
    "text", "timestamptz", "text", "text", "text", "boolean", "text", "text",
  ],
  upsertAppt: [
    "uuid", "uuid", "uuid", "uuid", "integer", "text", "text",
    "timestamptz", "text", "uuid", "text", "text", "text",
  ],
  enqueueOffboarding: ["uuid", "uuid", "uuid[]", "boolean", "text", "uuid", "uuid", "text"],
  createGroup: [
    "uuid", "uuid", "text", "text", "text", "uuid", "uuid",
    "text[]", "jsonb", "text", "uuid", "text",
  ],
  assignGroup: ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
};

describe("CRM V1 Phase 2 — Real PG18 Tags, Masking, Helper RPCs & Additive Analytics", () => {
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
  let recOriginId;
  const actors = {};
  const knownPiiTokens = new Set();

  async function seedUser(prefix, displayName, { enabled = true, withPerson = false } = {}) {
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
      const empCode = `HRP${String(9600 + seq).padStart(4, "0")}`;
      await db.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
         values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await db.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed CRM Phase 2 actor person link')`,
        [app, personId],
      );
    }
    return { auth, app, email, displayName, personId };
  }

  async function createCrmGroupAndAssign(code, name, roleCode, members) {
    const idem = nextUuid();
    const mktDeptId = deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
    assert.ok(mktDeptId, "MARKETING department must exist");
    const created = await rpcOn(
      db,
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth,
        OWNER.app,
        code,
        name,
        "CRM Phase 2 test group",
        mktDeptId,
        null,
        [],
        JSON.stringify([{ module_code: "crm", role_code: roleCode }]),
        "Create CRM group",
        idem,
        sha256(`grp:${code}:${idem}`),
      ],
      CASTS.createGroup,
    );
    const groupId = created.group?.group_id ?? created.group_id;
    assert.ok(groupId, `expected group_id from createGroup: ${JSON.stringify(created)}`);
    for (const member of members) {
      const aIdem = nextUuid();
      await rpcOn(
        db,
        "direct_entry_authz_assign_group_member_admin",
        [OWNER.auth, OWNER.app, member.app, groupId, 1, "Assign CRM role", aIdem, sha256(`mem:${member.app}:${groupId}:${aIdem}`)],
        CASTS.assignGroup,
      );
    }
    return groupId;
  }

  async function addDaysVn(baseIsoDate, offsetDays) {
    const { rows: [r] } = await db.query(
      "select ($1::date + $2::integer)::text as d",
      [baseIsoDate, offsetDays],
    );
    return r.d;
  }

  async function createSubmittedEntry({
    projectId,
    displayName,
    phone,
    cccd,
    workerId = null,
    firstWorkDate,
    offEffectiveDate = null,
    leaveReason = null,
    disableOffboardingAutoTrigger = false,
  }) {
    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(800000 + seq++).padStart(6, "0")}`;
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
           provider_type, labor_type, worker_id,
           intake_confirmation_status, intake_confirmed_at, transfer_activation_pending
         ) values (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5,
           $6::date, $7, $8::jsonb, $9::uuid, $10::uuid,
           'hrp', 'TEMPORARY', $11::uuid,
           'CONFIRMED', now(), false
         )`,
        [entryId, subId, candId, OWNER.app, projectId, firstWorkDate, empCode, JSON.stringify(details), recOriginId, teamId, workerId],
      );
      await db.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid",
        [subId],
      );

      let evVer = 1;
      const reasonIdOn = nextUuid();
      await db.query(
        "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'CRM P2 ON')",
        [reasonIdOn, OWNER.app],
      );
      await db.query(
        `insert into public.direct_entry_employment_status_events (
           entry_id, status, effective_date, leave_date, leave_reason_text,
           version, actor_user_id, reason_id
         ) values ($1::uuid, 'ON', $2::date, null, null, $3, $4::uuid, $5::uuid)`,
        [entryId, firstWorkDate, evVer++, OWNER.app, reasonIdOn],
      );
      if (offEffectiveDate) {
        // Historical offboarding fixture simulates pre-Phase-4 OFF rows so Phase 2 manual enqueue/live-check assertions remain intact.
        if (disableOffboardingAutoTrigger) {
          await db.query(
            "alter table public.direct_entry_employment_status_events disable trigger crm_direct_entry_employment_status_offboarding_trg",
          );
        }
        try {
          const reasonIdOff = nextUuid();
          await db.query(
            "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, 'CRM P2 OFF')",
            [reasonIdOff, OWNER.app],
          );
          await db.query(
            `insert into public.direct_entry_employment_status_events (
               entry_id, status, effective_date, leave_date, leave_reason_text,
               version, actor_user_id, reason_id
             ) values ($1::uuid, 'OFF', $2::date, $2::date, $3, $4, $5::uuid, $6::uuid)`,
            [entryId, offEffectiveDate, leaveReason ?? "Nghỉ việc cá nhân", evVer++, OWNER.app, reasonIdOff],
          );
        } finally {
          if (disableOffboardingAutoTrigger) {
            await db.query(
              "alter table public.direct_entry_employment_status_events enable trigger crm_direct_entry_employment_status_offboarding_trg",
            );
          }
        }
      }
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    if (displayName) knownPiiTokens.add(displayName);
    if (phone) knownPiiTokens.add(phone);
    if (cccd) knownPiiTokens.add(cccd);
    return { entryId, subId, empCode };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "crm-v1-phase2-pg18-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
    runBin(pgCtl, ["-D", pgData, "-l", pgLog, "-o", `-p ${port} -k "" -c listen_addresses=127.0.0.1`, "start"], {
      ignoreOutput: true,
    });
    started = true;

    db = await connect(port, "postgres", "crm_p2_setup");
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
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmp2pg18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount >= 312, `expected >= 312 migrations, got ${applyRes.appliedCount}`);

    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [OWNER.app, OWNER.auth, OWNER.name],
    );
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed CRM Phase 2 full admin'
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
        "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'CRMP2_PROV', 'Bắc Ninh')",
        [provinceId],
      );
      await db.query(
        "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'CRMP2_PARK', $2::uuid, 'KCN Quế Võ II', true)",
        [parkId, provinceId],
      );
    }

    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, active)
       values ('PROJ_P2_A', 'Dự án Phase2 A', true),
              ('PROJ_P2_B', 'Dự án Phase2 B', true)`,
    );

    teamId = nextUuid();
    recOriginId = nextUuid();
    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'CRMP2_REC_TEAM', 'Đội Tuyển dụng CRM P2', true)",
      [teamId],
    );
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'Recruiter CRM P2', true)",
      [recOriginId],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
      [recOriginId],
    );
    await db.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
      [recOriginId, teamId],
    );

    actors.agent1 = await seedUser("p2.agent1", "MKT Agent Một", { withPerson: true });
    actors.agent2 = await seedUser("p2.agent2", "MKT Agent Hai", { withPerson: true });
    actors.manager = await seedUser("p2.manager", "MKT Manager", { withPerson: true });
    actors.bod = await seedUser("p2.bod", "BOD Viewer");
    actors.ungranted = await seedUser("p2.ungranted", "Internal Ungranted");
    actors.disabledAgent = await seedUser("p2.disabled", "Disabled Agent", { enabled: false });

    const agentGrp = await createCrmGroupAndAssign("P2_AGENT_GRP", "P2 Agent Group", "CRM_AGENT", [actors.agent1, actors.agent2]);
    await createCrmGroupAndAssign("P2_MGR_GRP", "P2 Manager Group", "CRM_MANAGER", [actors.manager]);
    await createCrmGroupAndAssign("P2_BOD_GRP", "P2 BOD Group", "CRM_BOD_VIEWER", [actors.bod]);
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Prove disabled excluded from crm_assignees')`,
      [agentGrp, actors.disabledAgent.app],
    );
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

  it("1. Tags: 10 Vietnamese system seeds, list/upsert OCC + idempotency, and care-cycle tag RBAC", async () => {
    // Ungranted blocked; BOD_VIEWER allowed to list tags
    await expectRpcError(db, "crm_list_tags_v1", [actors.ungranted.auth, actors.ungranted.app, false], CASTS.listTags, "PT403");
    const seeded = await rpcOn(db, "crm_list_tags_v1", [actors.bod.auth, actors.bod.app, false], CASTS.listTags);
    assert.equal(seeded.items.length, 10);
    assert.deepEqual(
      seeded.items.map((t) => [t.code, t.label, t.color_key, t.stage_hint, t.sort_order, t.is_system_seed]),
      [
        ["MOI_TIEP_NHAN", "Mới tiếp nhận", "sky", "NEW", 10, true],
        ["MOI_GAP", "Mới gặp", "teal", "NEW", 20, true],
        ["DA_TU_VAN", "Đã tư vấn", "blue", "CONTACTING", 30, true],
        ["DANG_CAN_NHAC", "Đang cân nhắc", "indigo", "CONTACTING", 40, true],
        ["CHUA_DONG_Y", "Chưa đồng ý", "orange", "CONTACTING", 50, true],
        ["KHONG_NGHE_MAY", "Không nghe máy", "slate", "CONTACTING", 60, true],
        ["CAN_KY_TUC_XA", "Cần ký túc xá", "violet", null, 70, true],
        ["DA_HEN", "Đã hẹn", "amber", "INTERVIEW_SCHEDULED", 80, true],
        ["DA_DONG_Y_NHAN_VIEC", "Đã đồng ý nhận việc", "emerald", "INTERVIEW_SCHEDULED", 90, true],
        ["TU_CHOI_CO_VIEC_KHAC", "Từ chối / Đã có việc khác", "rose", "CLOSED_NO_CONVERT", 100, true],
      ],
    );

    // Agent denied crm_upsert_tag_v1
    await expectRpcError(
      db,
      "crm_upsert_tag_v1",
      [actors.agent1.auth, actors.agent1.app, null, null, "AGENT_TAG", "Agent Tag", "blue", null, 110, true, nextIdem("tag")],
      CASTS.upsertTag,
      "PT403",
    );

    // Manager creates custom tag + idempotency replay + conflict
    const tagIdem = nextIdem("tag_create");
    const created = await rpcOn(
      db,
      "crm_upsert_tag_v1",
      [actors.manager.auth, actors.manager.app, null, null, "UU_TIEN_CAO", "Ưu tiên cao", "amber", "CONTACTING", 105, true, tagIdem],
      CASTS.upsertTag,
    );
    assert.equal(created.replayed, false);
    assert.equal(created.tag.code, "UU_TIEN_CAO");
    assert.equal(created.tag.is_system_seed, false);
    assert.equal(created.tag.version, 1);

    const replayed = await rpcOn(
      db,
      "crm_upsert_tag_v1",
      [actors.manager.auth, actors.manager.app, null, null, "UU_TIEN_CAO", "Ưu tiên cao", "amber", "CONTACTING", 105, true, tagIdem],
      CASTS.upsertTag,
    );
    assert.equal(replayed.replayed, true);
    assert.equal(replayed.tag.tag_id, created.tag.tag_id);

    await expectRpcError(
      db,
      "crm_upsert_tag_v1",
      [actors.manager.auth, actors.manager.app, null, null, "UU_TIEN_CAO", "Khác payload", "amber", "CONTACTING", 105, true, tagIdem],
      CASTS.upsertTag,
      "PT409",
    );

    // Duplicate code with new key -> PT409
    await expectRpcError(
      db,
      "crm_upsert_tag_v1",
      [actors.manager.auth, actors.manager.app, null, null, "UU_TIEN_CAO", "Trùng mã", "blue", null, 106, true, nextIdem("tag_dup")],
      CASTS.upsertTag,
      "PT409",
    );

    // System seed code cannot be changed
    const seedTag = seeded.items[0];
    await expectRpcError(
      db,
      "crm_upsert_tag_v1",
      [actors.manager.auth, actors.manager.app, seedTag.tag_id, seedTag.version, "RENAMED_SEED", seedTag.label, seedTag.color_key, seedTag.stage_hint, 10, true, nextIdem("seed_mut")],
      CASTS.upsertTag,
      "PT400",
    );

    // Manager updates custom tag + OCC conflict on stale version
    const updatedTag = await rpcOn(
      db,
      "crm_upsert_tag_v1",
      [actors.manager.auth, actors.manager.app, created.tag.tag_id, 1, "UU_TIEN_CAO", "Ưu tiên rất cao", "rose", "CONTACTING", 105, false, nextIdem("tag_upd")],
      CASTS.upsertTag,
    );
    assert.equal(updatedTag.tag.version, 2);
    assert.equal(updatedTag.tag.active, false);

    await expectRpcError(
      db,
      "crm_upsert_tag_v1",
      [actors.manager.auth, actors.manager.app, created.tag.tag_id, 1, "UU_TIEN_CAO", "Stale", "rose", "CONTACTING", 105, true, nextIdem("tag_stale")],
      CASTS.upsertTag,
      "PT409",
    );

    const activeOnly = await rpcOn(db, "crm_list_tags_v1", [actors.agent1.auth, actors.agent1.app, false], CASTS.listTags);
    const allTags = await rpcOn(db, "crm_list_tags_v1", [actors.agent1.auth, actors.agent1.app, true], CASTS.listTags);
    assert.equal(activeOnly.items.length, 10);
    assert.equal(allTags.items.length, 11);

    // Create 1 QUEUED cycle + 1 ASSIGNED cycle (agent1) + 1 ASSIGNED cycle (agent2)
    const qLead = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("ext_tag_q_00000001"), "ZALO_OA", "Nguyễn Thị Tag Queued", "0912345678",
        null, null, null, null, null, null, null, null, "ext-tag-q",
        JSON.stringify({
          phone: "0912345678",
          applicant_phone: "0912345678",
          sdt: "0912345678",
          nested: { mobile: "0912345678", tel: "0912345678", contact_phone: "0912345678", note: "Quan tâm ca ngày" },
          source_campaign: "Zalo OA",
        }),
      ],
      CASTS.ingestExternal,
    );
    knownPiiTokens.add("Nguyễn Thị Tag Queued");
    knownPiiTokens.add("0912345678");

    const a1Lead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Trần Văn Agent1", "0923456789", "MANUAL", null, "PROJ_P2_A", parkId, provinceId, "Quế Võ", null, 1995, "MALE", true, false, nextIdem("man_a1")],
      CASTS.createManual,
    );
    knownPiiTokens.add("Trần Văn Agent1");
    knownPiiTokens.add("0923456789");

    const a2Lead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [actors.agent2.auth, actors.agent2.app, "Lê Văn Agent2", "0934567890", "MANUAL", null, "PROJ_P2_B", parkId, provinceId, "Yên Phong", null, 1994, "MALE", true, false, nextIdem("man_a2")],
      CASTS.createManual,
    );
    knownPiiTokens.add("Lê Văn Agent2");
    knownPiiTokens.add("0934567890");

    const tag1Id = seeded.items[0].tag_id;
    const tag2Id = seeded.items[2].tag_id;
    const tag3Id = seeded.items[6].tag_id;

    // Agent1 CANNOT tag QUEUED cycle or Agent2's cycle -> PT403
    await expectRpcError(
      db,
      "crm_set_care_cycle_tags_v1",
      [actors.agent1.auth, actors.agent1.app, [qLead.care_cycle_id], [tag1Id], "ADD", nextIdem("t_q_fail")],
      CASTS.setCycleTags,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_set_care_cycle_tags_v1",
      [actors.agent1.auth, actors.agent1.app, [a1Lead.care_cycle_id, a2Lead.care_cycle_id], [tag1Id], "ADD", nextIdem("t_a2_fail")],
      CASTS.setCycleTags,
      "PT403",
    );

    // Agent1 CAN SET/ADD/REMOVE on own ASSIGNED cycle
    const setRes = await rpcOn(
      db,
      "crm_set_care_cycle_tags_v1",
      [actors.agent1.auth, actors.agent1.app, [a1Lead.care_cycle_id], [tag1Id, tag2Id], "SET", nextIdem("t_a1_set")],
      CASTS.setCycleTags,
    );
    assert.equal(setRes.updated_count, 1);
    assert.deepEqual(setRes.care_cycle_ids, [a1Lead.care_cycle_id]);

    await rpcOn(
      db,
      "crm_set_care_cycle_tags_v1",
      [actors.agent1.auth, actors.agent1.app, [a1Lead.care_cycle_id], [tag3Id], "ADD", nextIdem("t_a1_add")],
      CASTS.setCycleTags,
    );
    await rpcOn(
      db,
      "crm_set_care_cycle_tags_v1",
      [actors.agent1.auth, actors.agent1.app, [a1Lead.care_cycle_id], [tag1Id], "REMOVE", nextIdem("t_a1_rem")],
      CASTS.setCycleTags,
    );

    const a1Detail = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.agent1.auth, actors.agent1.app, a1Lead.care_cycle_id], CASTS.cycleDetail);
    assert.deepEqual(a1Detail.cycle.tags.map((t) => t.tag_id), [tag2Id, tag3Id]);

    // Manager CAN tag QUEUED & Agent2 cycles
    const mgrTagRes = await rpcOn(
      db,
      "crm_set_care_cycle_tags_v1",
      [actors.manager.auth, actors.manager.app, [qLead.care_cycle_id, a2Lead.care_cycle_id], [tag1Id], "SET", nextIdem("t_mgr_set")],
      CASTS.setCycleTags,
    );
    assert.equal(mgrTagRes.updated_count, 2);

    // Agent2 cannot close directly (PT403); Manager closes a2Lead and Agent2 cannot tag CLOSED cycle -> PT403
    await expectRpcError(
      db,
      "crm_record_contact_attempt_v1",
      [actors.agent2.auth, actors.agent2.app, a2Lead.care_cycle_id, 1, "CALL", "OUTBOUND", "CONNECTED_NOT_INTERESTED", true, "Đã có việc", null, "CLOSED_NO_CONVERT", "HAS_OTHER_JOB", null, false, null, nextIdem("close_a2_deny")],
      CASTS.recordAttempt,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await rpcOn(
      db,
      "crm_record_contact_attempt_v1",
      [actors.manager.auth, actors.manager.app, a2Lead.care_cycle_id, 1, "CALL", "OUTBOUND", "CONNECTED_NOT_INTERESTED", true, "Đã có việc", null, "CLOSED_NO_CONVERT", "HAS_OTHER_JOB", null, false, null, nextIdem("close_a2")],
      CASTS.recordAttempt,
    );
    await expectRpcError(
      db,
      "crm_set_care_cycle_tags_v1",
      [actors.agent2.auth, actors.agent2.app, [a2Lead.care_cycle_id], [tag2Id], "ADD", nextIdem("t_closed_a2")],
      CASTS.setCycleTags,
      "PT403",
    );
  });

  it("2. SQL phone masking, raw_context scrub, middle-digit search oracle blocking, and v2 tag/schedule filters", async () => {
    // 2a. Unified Pool MINE-only: Agent querying QUEUED via v1/v2 sees 0 items (zero leakage), while Manager sees QUEUED unmasked
    const agentQueuedV2 = await rpcOn(
      db,
      "crm_list_care_cycles_v2",
      [actors.agent1.auth, actors.agent1.app, "QUEUED", null, null, null, null, null, null, "5678", false, false, false, 1, 20, null, null],
      CASTS.listCyclesV2,
    );
    assert.equal(agentQueuedV2.pagination.total_count, 0, "MINE-only agent sees 0 QUEUED leads via v2");

    const agentQueuedV1 = await rpcOn(
      db,
      "crm_list_care_cycles_v1",
      [actors.agent1.auth, actors.agent1.app, "QUEUED", null, null, null, null, null, null, "5678", false, false, false, 1, 20],
      CASTS.listCyclesV1,
    );
    assert.equal(agentQueuedV1.pagination.total_count, 0, "MINE-only agent sees 0 QUEUED leads via v1");

    // 2b. Middle-digit search oracle MUST be blocked for Agent on QUEUED leads (0 rows returned)
    for (const probe of ["3456", "0912", "45678", "0912345678", "678"]) {
      const oracleRes = await rpcOn(
        db,
        "crm_list_care_cycles_v2",
        [actors.agent1.auth, actors.agent1.app, "QUEUED", null, null, null, null, null, null, probe, false, false, false, 1, 20, null, null],
        CASTS.listCyclesV2,
      );
      assert.equal(oracleRes.pagination.total_count, 0, `agent QUEUED search "${probe}" must NOT match (oracle protection)`);
    }

    // Manager searching middle digits or full phone on QUEUED succeeds and sees unmasked phone + tags
    const mgrQueued = await rpcOn(
      db,
      "crm_list_care_cycles_v2",
      [actors.manager.auth, actors.manager.app, "QUEUED", null, null, null, null, null, null, "3456", false, false, false, 1, 20, null, null],
      CASTS.listCyclesV2,
    );
    assert.equal(mgrQueued.pagination.total_count, 1);
    assert.equal(mgrQueued.items[0].primary_phone, "0912345678");
    assert.equal(mgrQueued.items[0].phone_masked, false);
    assert.ok(Array.isArray(mgrQueued.items[0].tags) && mgrQueued.items[0].tags.length === 1);
    const qCycleId = mgrQueued.items[0].care_cycle_id;

    // 2c. Detail on QUEUED cycle: Agent gets PT403 CRM_FORBIDDEN; Manager sees unmasked phone & raw_context
    await expectRpcError(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.agent1.auth, actors.agent1.app, qCycleId],
      CASTS.cycleDetail,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    const mgrDetailQ = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.manager.auth, actors.manager.app, qCycleId], CASTS.cycleDetail);
    assert.equal(mgrDetailQ.cycle.phone_masked, false);
    assert.equal(mgrDetailQ.phones[0].phone_normalized, "0912345678");
    assert.equal(mgrDetailQ.lead_sources[0].raw_context.phone, "0912345678");

    // Agent on own ASSIGNED cycle sees unmasked phone & can search middle digits
    const agentAssignedMiddle = await rpcOn(
      db,
      "crm_list_care_cycles_v2",
      [actors.agent1.auth, actors.agent1.app, "ASSIGNED", null, null, null, null, null, null, "3456", false, false, false, 1, 20, null, null],
      CASTS.listCyclesV2,
    );
    assert.equal(agentAssignedMiddle.pagination.total_count, 1);
    assert.equal(agentAssignedMiddle.items[0].primary_phone, "0923456789");
    assert.equal(agentAssignedMiddle.items[0].phone_masked, false);

    // 2d. Schedule filters in Asia/Ho_Chi_Minh + Tag filter
    await expectRpcError(
      db,
      "crm_list_care_cycles_v2",
      [actors.manager.auth, actors.manager.app, null, null, null, null, null, null, null, null, false, false, false, 1, 20, null, "BOGUS_FILTER"],
      CASTS.listCyclesV2,
      "PT400",
    );

    // Seed cycles for OVERDUE, TODAY, TOMORROW, NEXT_7_DAYS, UNSCHEDULED, UNWORKED
    const cOverdue = await rpcOn(
      db, "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Schedule Overdue", "0941000001", "MANUAL", null, "PROJ_P2_A", parkId, provinceId, null, null, null, null, true, false, nextIdem("sch_ov")],
      CASTS.createManual,
    );
    await rpcOn(
      db, "crm_record_contact_attempt_v1",
      [actors.agent1.auth, actors.agent1.app, cOverdue.care_cycle_id, 1, "CALL", "OUTBOUND", "CONNECTED_CALLBACK", true, "Quá hạn", new Date(Date.now() - 3 * 3600_000).toISOString(), null, null, null, false, null, nextIdem("sch_ov_att")],
      CASTS.recordAttempt,
    );

    const cToday = await rpcOn(
      db, "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Schedule Today", "0941000002", "MANUAL", null, "PROJ_P2_A", parkId, provinceId, null, null, null, null, true, false, nextIdem("sch_td")],
      CASTS.createManual,
    );
    const { rows: [vnTs] } = await db.query(
      `select
         ((timezone('Asia/Ho_Chi_Minh', now())::date + time '23:30') at time zone 'Asia/Ho_Chi_Minh') as today_vn,
         (((timezone('Asia/Ho_Chi_Minh', now())::date + 1) + time '10:00') at time zone 'Asia/Ho_Chi_Minh') as tomorrow_vn,
         (((timezone('Asia/Ho_Chi_Minh', now())::date + 5) + time '10:00') at time zone 'Asia/Ho_Chi_Minh') as plus5_vn`,
    );
    await rpcOn(
      db, "crm_upsert_appointment_v1",
      [actors.agent1.auth, actors.agent1.app, cToday.care_cycle_id, null, null, "INTERVIEW", "SCHEDULED", vnTs.today_vn.toISOString(), "PROJ_P2_A", parkId, null, "Hẹn hôm nay", nextIdem("sch_td_appt")],
      CASTS.upsertAppt,
    );

    const cTomorrow = await rpcOn(
      db, "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Schedule Tomorrow", "0941000003", "MANUAL", null, "PROJ_P2_A", parkId, provinceId, null, null, null, null, true, false, nextIdem("sch_tm")],
      CASTS.createManual,
    );
    await rpcOn(
      db, "crm_upsert_appointment_v1",
      [actors.agent1.auth, actors.agent1.app, cTomorrow.care_cycle_id, null, null, "CALLBACK", "SCHEDULED", vnTs.tomorrow_vn.toISOString(), "PROJ_P2_A", parkId, null, "Hẹn ngày mai", nextIdem("sch_tm_appt")],
      CASTS.upsertAppt,
    );

    const cPlus5 = await rpcOn(
      db, "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Schedule Plus5", "0941000004", "MANUAL", null, "PROJ_P2_A", parkId, provinceId, null, null, null, null, true, false, nextIdem("sch_p5")],
      CASTS.createManual,
    );
    await rpcOn(
      db, "crm_record_contact_attempt_v1",
      [actors.agent1.auth, actors.agent1.app, cPlus5.care_cycle_id, 1, "CALL", "OUTBOUND", "CONNECTED_CALLBACK", true, "Hẹn 5 ngày", vnTs.plus5_vn.toISOString(), null, null, null, false, null, nextIdem("sch_p5_att")],
      CASTS.recordAttempt,
    );
    knownPiiTokens.add("0941000001");
    knownPiiTokens.add("0941000002");
    knownPiiTokens.add("0941000003");
    knownPiiTokens.add("0941000004");

    const checkSchedule = async (mode) =>
      (await rpcOn(
        db,
        "crm_list_care_cycles_v2",
        [actors.agent1.auth, actors.agent1.app, null, null, null, null, null, null, null, null, false, false, false, 1, 50, null, mode],
        CASTS.listCyclesV2,
      )).items.map((x) => x.care_cycle_id);

    assert.ok((await checkSchedule("OVERDUE")).includes(cOverdue.care_cycle_id));
    assert.ok((await checkSchedule("TODAY")).includes(cToday.care_cycle_id));
    assert.ok((await checkSchedule("TOMORROW")).includes(cTomorrow.care_cycle_id));
    const next7 = await checkSchedule("NEXT_7_DAYS");
    assert.ok(next7.includes(cToday.care_cycle_id) && next7.includes(cTomorrow.care_cycle_id) && next7.includes(cPlus5.care_cycle_id));
    assert.ok((await checkSchedule("SCHEDULED")).includes(cPlus5.care_cycle_id));
    assert.equal((await checkSchedule("UNSCHEDULED")).includes(qCycleId), false, "agent MINE-only UNSCHEDULED excludes QUEUED lead");
    const mgrUnscheduled = (await rpcOn(
      db,
      "crm_list_care_cycles_v2",
      [actors.manager.auth, actors.manager.app, null, null, null, null, null, null, null, null, false, false, false, 1, 50, null, "UNSCHEDULED"],
      CASTS.listCyclesV2,
    )).items.map((x) => x.care_cycle_id);
    assert.ok(mgrUnscheduled.includes(qCycleId));
    assert.ok((await checkSchedule("UNWORKED")).includes(cToday.care_cycle_id));
    assert.ok(!(await checkSchedule("UNWORKED")).includes(cOverdue.care_cycle_id));

    const tagsResp = await rpcOn(db, "crm_list_tags_v1", [actors.agent1.auth, actors.agent1.app, false], CASTS.listTags);
    const daTuVanTagId = tagsResp.items.find((t) => t.code === "DA_TU_VAN").tag_id;
    const tagFiltered = await rpcOn(
      db,
      "crm_list_care_cycles_v2",
      [actors.agent1.auth, actors.agent1.app, null, null, null, null, null, null, null, null, false, false, false, 1, 20, [daTuVanTagId], null],
      CASTS.listCyclesV2,
    );
    assert.equal(tagFiltered.pagination.total_count, 1);
    assert.equal(tagFiltered.items[0].full_name, "Trần Văn Agent1");
  });

  it("3. Operational Helper RPCs: crm_check_phone_live_v1, crm_convert_tier1_by_cccd_v1 (incl. concurrency), crm_get_reference_catalogs_v1", async () => {
    // 3a. crm_check_phone_live_v1
    await expectRpcError(db, "crm_check_phone_live_v1", [actors.bod.auth, actors.bod.app, "0988000111"], CASTS.checkPhoneLive, "PT403");
    await expectRpcError(db, "crm_check_phone_live_v1", [actors.agent1.auth, actors.agent1.app, "not-a-phone"], CASTS.checkPhoneLive, "PT400");

    const missCheck = await rpcOn(db, "crm_check_phone_live_v1", [actors.agent1.auth, actors.agent1.app, "0999888777"], CASTS.checkPhoneLive);
    assert.deepEqual(missCheck, {
      phone_normalized: "0999888777",
      existing_crm: null,
      former_worker: null,
    });

    // Seed an OFF former worker who also has an active protected CRM cycle
    const offDate = await addDaysVn(todayVn, -21);
    const workDate = await addDaysVn(todayVn, -45);
    const wProfile = await rpcOn(
      db,
      "worker_identity_create_profile_guarded",
      ["VERIFIED", "Võ Văn Tái Quay Lại", "079200020001", "CCCD_12", "1993-04-12", "MALE", "0955000111", "Bắc Ninh", null, null, null, OWNER.app, "INTAKE_CREATE", null, null],
      ["text", "text", "text", "text", "date", "text", "text", "text", "date", "text", "uuid", "uuid", "text", "uuid", "text"],
    );
    knownPiiTokens.add("079200020001");
    const offEntry = await createSubmittedEntry({
      projectId: "PROJ_P2_B",
      displayName: "Võ Văn Tái Quay Lại",
      phone: "0955000111",
      cccd: "079200020001",
      workerId: wProfile.worker_id,
      firstWorkDate: workDate,
      offEffectiveDate: offDate,
      leaveReason: "Chủ động xin nghỉ về quê (ghi chú riêng tư)",
      disableOffboardingAutoTrigger: true,
    });
    await expectRpcError(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [actors.agent1.auth, actors.agent1.app, [offEntry.entryId], true, null, parkId, null, nextIdem("enq_off_deny")],
      CASTS.enqueueOffboarding,
      "PT403",
    );
    const enqOffRes = await rpcOn(
      db,
      "crm_enqueue_offboarding_candidates_v1",
      [actors.manager.auth, actors.manager.app, [offEntry.entryId], false, null, parkId, null, nextIdem("enq_off")],
      CASTS.enqueueOffboarding,
    );
    await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", [enqOffRes.enqueued[0].care_cycle_id], actors.agent1.app, null, "Giao cho MKT Agent 1", nextIdem("enq_off_assign")],
      CASTS.assignClaim,
    );

    const liveCheck = await rpcOn(db, "crm_check_phone_live_v1", [actors.agent2.auth, actors.agent2.app, "+84 955-000.111"], CASTS.checkPhoneLive);
    assert.equal(liveCheck.phone_normalized, "0955000111");
    assert.equal(liveCheck.existing_crm.exists, true);
    assert.equal(liveCheck.existing_crm.open_queue_state, "ASSIGNED");
    assert.equal(liveCheck.existing_crm.is_protected, true);
    assert.equal(liveCheck.existing_crm.assigned_display_name, "MKT Agent Một");
    assert.ok(liveCheck.existing_crm.protection_expires_at);
    assert.equal(liveCheck.former_worker.worker_id, wProfile.worker_id);
    assert.equal(liveCheck.former_worker.worker_code, wProfile.worker_code);
    assert.equal(liveCheck.former_worker.current_status, "OFF");
    assert.equal(liveCheck.former_worker.last_project_name, "Dự án Phase2 B");
    assert.equal(liveCheck.former_worker.last_off_date, offDate);
    assert.equal(liveCheck.former_worker.days_since_off, 21);
    const liveSerialized = JSON.stringify(liveCheck);
    assert.equal(liveSerialized.includes("079200020001"), false, "crm_check_phone_live_v1 must contain 0 CCCD");
    assert.equal(liveSerialized.includes("ghi chú riêng tư"), false, "crm_check_phone_live_v1 must contain 0 private notes");

    // 3a-bis. Unlinked historical direct_entries fallback (worker_id is null) + normalized phone expression indexes
    const legacyOffEntry = await createSubmittedEntry({
      projectId: "PROJ_P2_A",
      displayName: "Trịnh Thị Lịch Sử Chưa Gắn",
      phone: "0944111222",
      cccd: "079200029999",
      workerId: null,
      firstWorkDate: workDate,
      offEffectiveDate: offDate,
      leaveReason: "Hết hạn thời vụ (ghi chú lịch sử kín)",
      disableOffboardingAutoTrigger: true,
    });
    assert.ok(legacyOffEntry.entryId);
    knownPiiTokens.add("079200029999");

    const legacyLiveCheck = await rpcOn(
      db,
      "crm_check_phone_live_v1",
      [actors.agent1.auth, actors.agent1.app, "+84 (944) 111-222"],
      CASTS.checkPhoneLive,
    );
    assert.equal(legacyLiveCheck.phone_normalized, "0944111222");
    assert.equal(legacyLiveCheck.former_worker.worker_id, null);
    assert.equal(legacyLiveCheck.former_worker.worker_code, null);
    assert.equal(legacyLiveCheck.former_worker.display_name, "Trịnh Thị Lịch Sử Chưa Gắn");
    assert.equal(legacyLiveCheck.former_worker.current_status, "OFF");
    assert.equal(legacyLiveCheck.former_worker.last_project_name, "Dự án Phase2 A");
    assert.equal(JSON.stringify(legacyLiveCheck).includes("079200029999"), false);
    assert.equal(JSON.stringify(legacyLiveCheck).includes("ghi chú lịch sử kín"), false);

    const { rows: phoneIdxRows } = await db.query(
      `select c.relname, i.indisvalid
         from pg_catalog.pg_index i
         join pg_catalog.pg_class c on c.oid = i.indexrelid
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname in ('worker_profiles_active_norm_phone_idx', 'direct_entries_provided_norm_phone_idx')
        order by c.relname asc`,
    );
    assert.deepEqual(phoneIdxRows, [
      { relname: "direct_entries_provided_norm_phone_idx", indisvalid: true },
      { relname: "worker_profiles_active_norm_phone_idx", indisvalid: true },
    ]);

    // 3b. crm_convert_tier1_by_cccd_v1
    const convLead1 = await rpcOn(
      db, "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Đặng Thị Tier1 Mới", "0955000222", "MANUAL", null, "PROJ_P2_A", parkId, provinceId, null, null, 1996, "FEMALE", true, false, nextIdem("t1_new")],
      CASTS.createManual,
    );
    knownPiiTokens.add("Đặng Thị Tier1 Mới");
    knownPiiTokens.add("0955000222");
    knownPiiTokens.add("079200020002");

    // Invalid CCCD -> 22023
    await expectRpcError(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [actors.agent1.auth, actors.agent1.app, convLead1.care_cycle_id, "000000000000", "Đặng Thị Tier1 Mới", null, null, null, null, "PROJ_P2_A", null, nextIdem("t1_bad_cccd")],
      CASTS.convertTier1Cccd,
      "22023",
    );

    // Other agent denied PT403
    await expectRpcError(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [actors.agent2.auth, actors.agent2.app, convLead1.care_cycle_id, "079200020002", "Đặng Thị Tier1 Mới", "1996-03-15", "FEMALE", "0955000222", "Bắc Ninh", "PROJ_P2_A", null, nextIdem("t1_forbidden")],
      CASTS.convertTier1Cccd,
      "PT403",
    );

    // Valid new-worker CCCD conversion + idempotency replay
    const t1Idem = nextIdem("t1_ok");
    const convRes = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [actors.agent1.auth, actors.agent1.app, convLead1.care_cycle_id, "0792-0002-0002", "Đặng Thị Tier1 Mới", "1996-03-15", "FEMALE", "0955000222", "Bắc Ninh", "PROJ_P2_A", "Đã nhận hồ sơ", t1Idem],
      CASTS.convertTier1Cccd,
    );
    assert.equal(convRes.replayed, false);
    assert.equal(convRes.created_new_worker, true);
    assert.match(convRes.worker_code, /^NLD-[0-9]{7,}$/);
    assert.equal(convRes.conversion.conversion_status, "WAITING_ENTRY");
    assert.equal(convRes.conversion.cycle_stage, "PENDING_INTAKE");

    const convReplay = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [actors.agent1.auth, actors.agent1.app, convLead1.care_cycle_id, "0792-0002-0002", "Đặng Thị Tier1 Mới", "1996-03-15", "FEMALE", "0955000222", "Bắc Ninh", "PROJ_P2_A", "Đã nhận hồ sơ", t1Idem],
      CASTS.convertTier1Cccd,
    );
    assert.equal(convReplay.replayed, true);
    assert.equal(convReplay.worker_id, convRes.worker_id);

    // Verify worker_code appears in crm_list_care_cycles_v2
    const listedWithWorkerCode = await rpcOn(
      db,
      "crm_list_care_cycles_v2",
      [actors.agent1.auth, actors.agent1.app, "ASSIGNED", "PENDING_INTAKE", null, null, null, null, null, "Tier1 Mới", false, false, false, 1, 10, null, null],
      CASTS.listCyclesV2,
    );
    assert.equal(listedWithWorkerCode.items[0].worker_code, convRes.worker_code);

    // Existing active unlinked worker_profiles CCCD -> created_new_worker = false;
    // Already-linked worker CCCD on another contact -> PT409 WORKER_ALREADY_LINKED_TO_OTHER_CONTACT
    const unlinkedWorker = await rpcOn(
      db,
      "worker_identity_create_profile_guarded",
      ["VERIFIED", "Phan Thị Sẵn Hồ Sơ", "079200020088", "CCCD_12", "1995-08-20", "FEMALE", "0955000333", "Bắc Ninh", null, null, null, OWNER.app, "INTAKE_CREATE", null, null],
      ["text", "text", "text", "text", "date", "text", "text", "text", "date", "text", "uuid", "uuid", "text", "uuid", "text"],
    );
    knownPiiTokens.add("079200020088");
    const convLead2 = await rpcOn(
      db, "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Phan Thị Sẵn Hồ Sơ", "0955000333", "MANUAL", null, "PROJ_P2_B", parkId, provinceId, null, null, 1995, "FEMALE", true, false, nextIdem("t1_reuse_lead")],
      CASTS.createManual,
    );
    knownPiiTokens.add("0955000333");
    knownPiiTokens.add("Phan Thị Sẵn Hồ Sơ");

    await expectRpcError(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [actors.agent1.auth, actors.agent1.app, convLead2.care_cycle_id, "079200020001", "Võ Văn Tái Quay Lại", null, null, null, null, "PROJ_P2_B", null, nextIdem("t1_other_contact")],
      CASTS.convertTier1Cccd,
      "PT409",
      /WORKER_ALREADY_LINKED_TO_OTHER_CONTACT/,
    );

    const reuseRes = await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [actors.agent1.auth, actors.agent1.app, convLead2.care_cycle_id, "079200020088", "Phan Thị Sẵn Hồ Sơ", null, null, null, null, "PROJ_P2_B", null, nextIdem("t1_reuse")],
      CASTS.convertTier1Cccd,
    );
    assert.equal(reuseRes.created_new_worker, false);
    assert.equal(reuseRes.worker_id, unlinkedWorker.worker_id);
    assert.equal(reuseRes.worker_code, unlinkedWorker.worker_code);

    // Open review hold on CCCD blocks Tier 1 creation fail-closed with PT409
    await db.query(
      `insert into public.worker_identity_review_holds (national_id_normalized, hold_status, hold_reason)
       values ('079200020099', 'OPEN', 'LEGACY_IDENTITY_CONFLICT')`,
    );
    await expectRpcError(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [actors.agent1.auth, actors.agent1.app, convLead2.care_cycle_id, "079200020099", "Held CCCD", null, null, null, null, "PROJ_P2_B", null, nextIdem("t1_hold")],
      CASTS.convertTier1Cccd,
      "PT409",
    );

    // Real PG18 concurrency test: 2 parallel calls with same new CCCD across 2 different ASSIGNED cycles
    const race1 = await rpcOn(
      db, "crm_create_manual_lead_v1",
      [actors.agent1.auth, actors.agent1.app, "Race CCCD Một", "0955000441", "MANUAL", null, "PROJ_P2_A", parkId, provinceId, null, null, null, null, true, false, nextIdem("race1")],
      CASTS.createManual,
    );
    const race2 = await rpcOn(
      db, "crm_create_manual_lead_v1",
      [actors.agent2.auth, actors.agent2.app, "Race CCCD Hai", "0955000442", "MANUAL", null, "PROJ_P2_A", parkId, provinceId, null, null, null, null, true, false, nextIdem("race2")],
      CASTS.createManual,
    );
    const c1 = await connect(port, "postgres", "crm_race_1");
    const c2 = await connect(port, "postgres", "crm_race_2");
    clients.push(c1, c2);

    const raceCccd = "079200020077";
    knownPiiTokens.add(raceCccd);
    const [r1, r2] = await Promise.allSettled([
      rpcOn(c1, "crm_convert_tier1_by_cccd_v1", [actors.agent1.auth, actors.agent1.app, race1.care_cycle_id, raceCccd, "Race CCCD Một", null, null, null, null, "PROJ_P2_A", null, nextIdem("race_exec1")], CASTS.convertTier1Cccd),
      rpcOn(c2, "crm_convert_tier1_by_cccd_v1", [actors.agent2.auth, actors.agent2.app, race2.care_cycle_id, raceCccd, "Race CCCD Hai", null, null, null, null, "PROJ_P2_A", null, nextIdem("race_exec2")], CASTS.convertTier1Cccd),
    ]);
    const fulfilled = [r1, r2].filter((x) => x.status === "fulfilled");
    const rejected = [r1, r2].filter((x) => x.status === "rejected");
    assert.equal(fulfilled.length, 1, "exactly one concurrent Tier1 CCCD conversion wins");
    assert.equal(rejected.length, 1, "second concurrent Tier1 CCCD conversion fails cleanly with PT409");
    assert.equal(rejected[0].reason?.code, "PT409");
    assert.equal(fulfilled[0].value.created_new_worker, true);

    // 3c. crm_get_reference_catalogs_v1 (tags include active: true) & crm_get_today_workspace_v1 (due_cycles include tags)
    const catAgent = await rpcOn(db, "crm_get_reference_catalogs_v1", [actors.agent1.auth, actors.agent1.app], CASTS.refCatalogs);
    assert.ok(catAgent.projects.some((p) => p.project_id === "PROJ_P2_A"));
    assert.ok(catAgent.industrial_parks.some((ip) => ip.industrial_park_id === parkId));
    assert.ok(catAgent.provinces.some((pr) => pr.province_id === provinceId));
    assert.equal(catAgent.tags.length, 10);
    assert.ok(catAgent.tags.every((t) => t.active === true), "every tag in crm_get_reference_catalogs_v1 must include active: true");
    assert.deepEqual(catAgent.crm_assignees, [], "crm_assignees must be empty when can_manage_crm = false");

    const catMgr = await rpcOn(db, "crm_get_reference_catalogs_v1", [actors.manager.auth, actors.manager.app], CASTS.refCatalogs);
    assert.ok(catMgr.crm_assignees.some((u) => u.app_user_id === actors.agent1.app && u.roles.includes("CRM_AGENT")));
    assert.ok(catMgr.crm_assignees.some((u) => u.app_user_id === actors.manager.app && u.roles.includes("CRM_MANAGER")));
    assert.equal(catMgr.crm_assignees.some((u) => u.app_user_id === actors.bod.app), false, "CRM_BOD_VIEWER excluded from crm_assignees");
    assert.equal(catMgr.crm_assignees.some((u) => u.app_user_id === actors.disabledAgent.app), false, "disabled user excluded from crm_assignees");

    const todayWs = await rpcOn(db, "crm_get_today_workspace_v1", [actors.agent1.auth, actors.agent1.app], CASTS.todayWorkspace);
    assert.ok(Array.isArray(todayWs.due_cycles) && todayWs.due_cycles.length >= 1);
    assert.ok(todayWs.due_cycles.every((c) => Array.isArray(c.tags)), "every due_cycles item must include tags array");
    const taggedTodayItem = todayWs.due_cycles.find((c) => c.full_name === "Trần Văn Agent1");
    assert.ok(taggedTodayItem, "tagged agent1 cycle must appear in due_cycles");
    assert.deepEqual(taggedTodayItem.tags.map((t) => t.code), ["DA_TU_VAN", "CAN_KY_TUC_XA"]);
  });

  it("4. Additive Analytics (crm_get_analytics_summary_v1): funnel, by_mkt_staff, by_tag, new vs recare conversions, 0-PII", async () => {
    // Link a submitted entry for Đặng Thị Tier1 Mới (new lead) and Võ Văn Tái Quay Lại (offboarding recare) so both convert!
    const { rows: [t1NewRow] } = await db.query(
      `select worker_id::text from public.crm_contacts where full_name = 'Đặng Thị Tier1 Mới'`,
    );
    await createSubmittedEntry({
      projectId: "PROJ_P2_A",
      displayName: "Đặng Thị Tier1 Mới",
      phone: "0955000222",
      cccd: "079200020002",
      workerId: t1NewRow.worker_id,
      firstWorkDate: todayVn,
    });

    const { rows: [offContactRow] } = await db.query(
      `select ct.worker_id::text as worker_id, c.care_cycle_id::text as care_cycle_id
         from public.crm_contacts ct
         join public.crm_care_cycles c on c.contact_id = ct.contact_id
        where ct.full_name = 'Võ Văn Tái Quay Lại'
          and c.queue_state = 'ASSIGNED'
        order by c.created_at desc
        limit 1`,
    );
    await rpcOn(
      db,
      "crm_convert_tier1_by_cccd_v1",
      [
        actors.agent1.auth,
        actors.agent1.app,
        offContactRow.care_cycle_id,
        "079200020001",
        "Võ Văn Tái Quay Lại",
        null,
        null,
        null,
        null,
        "PROJ_P2_B",
        "Chốt tái quay lại Bước 4",
        nextIdem("t1_recare_off"),
      ],
      CASTS.convertTier1Cccd,
    );
    await createSubmittedEntry({
      projectId: "PROJ_P2_B",
      displayName: "Võ Văn Tái Quay Lại",
      phone: "0955000111",
      cccd: "079200020001",
      workerId: offContactRow.worker_id,
      firstWorkDate: todayVn,
    });

    const summary = await rpcOn(
      db,
      "crm_get_analytics_summary_v1",
      [actors.bod.auth, actors.bod.app, null, null, null, null, null],
      CASTS.analytics,
    );

    // Existing keys intact
    assert.ok(summary.funnel.total_cycles >= 8);
    assert.equal(summary.funnel.converted_count, 2);
    assert.ok(Array.isArray(summary.by_source_channel));
    assert.ok(Array.isArray(summary.by_campaign));
    assert.ok(Array.isArray(summary.by_mkt_staff));
    assert.ok(Array.isArray(summary.by_project));

    // New additive funnel metrics
    assert.ok(summary.funnel.first_contacted_count >= 3);
    assert.ok(summary.funnel.total_attempts_count >= 3);
    assert.ok(summary.funnel.scheduled_appointments_count >= 2);
    assert.ok(summary.funnel.overdue_open_count >= 1);
    assert.equal(summary.funnel.converted_new_lead_count, 1);
    assert.equal(summary.funnel.converted_recare_off_count, 1);

    // New additive by_mkt_staff metrics
    const agent1Row = summary.by_mkt_staff.find((r) => r.app_user_id === actors.agent1.app);
    assert.ok(agent1Row);
    assert.equal(agent1Row.converted_count, 2);
    assert.equal(agent1Row.converted_new_lead_count, 1);
    assert.equal(agent1Row.converted_recare_off_count, 1);
    assert.ok(agent1Row.first_contacted_count >= 2);
    assert.ok(agent1Row.total_attempts_count >= 2);
    assert.ok(agent1Row.scheduled_appointments_count >= 2);
    assert.ok(agent1Row.overdue_open_count >= 1);

    // Top-level by_tag (0-PII)
    assert.ok(Array.isArray(summary.by_tag) && summary.by_tag.length >= 2);
    const daTuVanStat = summary.by_tag.find((t) => t.code === "DA_TU_VAN");
    assert.equal(daTuVanStat.cycle_count, 1);
    assert.equal(daTuVanStat.color_key, "blue");

    // Strict 0-PII check
    const serialized = JSON.stringify(summary);
    const noUuids = serialized.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>");
    assert.equal(/(^|[^0-9])0[0-9]{9,10}([^0-9]|$)/.test(noUuids), false, "analytics must contain zero phone numbers");
    assert.equal(/[0-9]{12}/.test(noUuids), false, "analytics must contain zero 12-digit CCCDs");
    for (const token of knownPiiTokens) {
      assert.equal(serialized.includes(token), false, `analytics leaked PII token: ${token}`);
    }
  });
});
