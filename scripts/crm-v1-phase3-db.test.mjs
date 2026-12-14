/**
 * CRM V1 Phase 3 (Omnichannel Inbox) — Real PostgreSQL 18 Integration & Concurrency Suite.
 *
 * Pure ESM (`node --test`). Covers:
 *   1. FORCE RLS & 0 table grants on `crm_channel_accounts`, `crm_conversations`,
 *      `crm_conversation_messages` + append-only trigger (`DELETE`/body `UPDATE` blocked,
 *      `SENT -> DELIVERED|FAILED` allowed).
 *   2. Channel account CRUD (`CRM_ADMIN` only, OCC conflict, idempotency, token preservation
 *      on metadata edit, ZERO ciphertext leakage in `crm_list_channel_accounts_v1`, internal
 *      expiring-token lookup & refresh updater for 25h Zalo OA tokens).
 *   3. Webhook ingestion idempotency on `(conversation_id, provider_msg_id)`, echo
 *      discrimination (`OUTBOUND_AGENT`/`OUTBOUND_ZNS` `SENT -> DELIVERED` vs Bot n8n
 *      `OUTBOUND_BOT` preserving `waiting_agent_reply_since` on `HUMAN_TALKING`), and
 *      hard phone redaction `09****1234` in `body_text` & `last_message_preview` without
 *      mangling 12-digit CCCD.
 *   4. Assign & Claim when `has_phone = false` (auto-opens `ASSIGNED` cycle, 15m handover),
 *      `OUTBOUND_AGENT` (30m handover, resets unread, clears SLA, sets `first_agent_reply_at`),
 *      and `OUTBOUND_ZNS` logging for phone-only leads without an existing conversation.
 *   5. Auto phone extraction + dynamic protection merge on webhook & manual
 *      `crm_attach_phone_to_social_contact_v1` (protected owner, expired transfer, shared phone).
 *   6. SLA > 10m alert (`sla_breached`, `only_sla_breached` filter) & dynamic quick replies
 *      (`/luong`, `/phucap`, `/ca`, `/hoso`, `/cong`) from active `recruitment_project_briefs`.
 *   7. Real PG18 multi-connection 4-way concurrent `CLAIM` (same conversation + pool claim):
 *      exact 1 winner on single target, 0 `40P01` deadlocks, 0 `23505` violations.
 *   8. Strict `0-PII` for `CRM_BOD_VIEWER` (`PT403` on all inbox RPCs + exact `omnichannel`
 *      counters in `crm_get_analytics_summary_v1` with zero phone/name/body/token PII).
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
  auth: "c3000000-0000-4000-8000-000000000001",
  app: "c3000000-0000-4000-8000-000000000002",
  email: "owner.crmp3@hrpartner.vn",
  name: "CRM Phase3 Owner",
};

let seq = 1;
const nextUuid = () => `c3100000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "crmp3") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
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

async function connect(port, database = "postgres", appName = "crm_p3_test") {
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
  listChannels: ["uuid", "uuid", "boolean"],
  upsertChannel: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text",
    "text", "text", "timestamptz", "timestamptz", "text", "text", "boolean", "text",
  ],
  getCredentials: ["uuid", "text", "text", "integer"],
  updateTokenRefresh: ["uuid", "text", "text", "timestamptz", "timestamptz", "text"],
  ingestWebhook: [
    "text", "text", "text", "text", "text", "text", "text", "jsonb",
    "text", "text", "text", "text", "text", "timestamptz",
  ],
  listConversations: ["uuid", "uuid", "text", "text", "uuid", "boolean", "text", "integer", "integer"],
  getThread: ["uuid", "uuid", "uuid", "uuid", "uuid", "integer"],
  assignOrClaimConv: ["uuid", "uuid", "text", "uuid", "uuid", "text", "text"],
  recordOutbound: [
    "uuid", "uuid", "uuid", "uuid", "uuid", "uuid", "text", "text",
    "text", "text", "jsonb", "text", "text", "text",
  ],
  attachPhone: ["uuid", "uuid", "uuid", "text", "boolean", "text"],
  listQuickReplies: ["uuid", "uuid", "text"],
  analytics: ["uuid", "uuid", "date", "date", "text", "uuid", "text"],
  createManual: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text",
  ],
  listCyclesV2: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid",
    "uuid", "text", "boolean", "boolean", "boolean", "integer", "integer", "uuid[]", "text",
  ],
  cycleDetail: ["uuid", "uuid", "uuid"],
  refCatalogs: ["uuid", "uuid"],
  dispatchWeights: ["uuid", "uuid"],
  listCyclesV4: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid", "uuid", "text",
    "boolean", "boolean", "boolean", "integer", "integer", "uuid[]", "text", "text",
    "text", "text", "integer", "boolean", "boolean", "text",
  ],
  listTags: ["uuid", "uuid", "boolean"],
  setCycleTags: ["uuid", "uuid", "uuid[]", "uuid[]", "text", "text"],
  createGroup: [
    "uuid", "uuid", "text", "text", "text", "uuid", "uuid",
    "text[]", "jsonb", "text", "uuid", "text",
  ],
  assignGroup: ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
};

function makeBriefPayload(projectId, parkId, customerName, overrides = {}) {
  return {
    project_id: projectId,
    industrial_park_id: parkId,
    general: {
      customer_name: customerName,
      investment_origin: "Nhật Bản",
      manufacturing_industry: "Điện tử",
      job_description: "Lắp ráp linh kiện phòng sạch",
      environment_types: ["CLEAN_ROOM"],
      work_postures: ["SITTING"],
      shift_pattern: "TWO_SHIFTS",
      shift_details: "Ca ngày 08h-20h / Ca đêm 20h-08h",
      manager_name: "PM Phase3",
      manager_phone: "0911222333",
      labor_type_keys: ["CHINH_THUC"],
      supply_schedule_text: "Đón cổng lúc 07h30 hàng ngày",
      expected_headcount: 80,
      ...(overrides.general ?? {}),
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
      ...(overrides.candidate ?? {}),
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
      other_allowance_text: "Phụ cấp phòng sạch 300k",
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
      ppe_details: "Áo phòng sạch + giày",
      other_benefits: "Hỗ trợ KTX miễn phí",
      ...(overrides.compensation ?? {}),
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
      ...(overrides.documents ?? {}),
    },
  };
}

describe("CRM V1 Phase 3 — Real PG18 Omnichannel Inbox, Handover, Redaction, Concurrency & 0-PII", () => {
  let tmpDir;
  let pgData;
  let pgLog;
  let port;
  let pgCtl;
  let started = false;
  let db;
  const clients = [];

  let deptByKey = {};
  let parkId;
  let provinceId;
  let teamId;
  let pmRecId;
  let pmActor;
  const actors = {};
  const knownPiiTokens = new Set();

  let zaloChannelId;
  let fbChannelId;
  let freshZaloChannelId;
  let inactiveChannelId;
  let agentGroupId;

  const ZALO_EXT_ID = "oa_hrp_main_001";
  const ZALO_APP_ID = "zalo_app_bi_crm";
  const ZALO_BOT_APP_ID = "zalo_app_n8n_bot";
  const FB_EXT_ID = "fb_page_hrp_001";
  const FB_APP_ID = "fb_app_bi_crm";
  const FB_BOT_APP_ID = "fb_app_n8n_bot";

  const CIPHER_ACCESS_1 = "v1:aW5pdGlhbF96YWxvX2FjY2Vzc190b2tlbl9jaXBoZXJ0ZXh0:tag1";
  const CIPHER_REFRESH_1 = "v1:aW5pdGlhbF96YWxvX3JlZnJlc2hfdG9rZW5fY2lwaGVydGV4dA==:tag1";
  const CIPHER_ACCESS_2 = "v1:cmVmcmVzaGVkX3phbG9fYWNjZXNzX3Rva2VuX2NpcGhlcnRleHQ=:tag2";
  const CIPHER_REFRESH_2 = "v1:cmVmcmVzaGVkX3phbG9fcmVmcmVzaF90b2tlbl9jaXBoZXJ0ZXh0:tag2";
  const CIPHER_FB_ACCESS = "v1:ZmJfcGFnZV9hY2Nlc3NfdG9rZW5fY2lwaGVydGV4dA==:tagfb";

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
      const empCode = `HRP${String(9700 + seq).padStart(4, "0")}`;
      await db.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
         values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await db.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed CRM Phase 3 actor person link')`,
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
        "CRM Phase 3 test group",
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

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "crm-v1-phase3-pg18-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
    runBin(pgCtl, ["-D", pgData, "-l", pgLog, "-o", `-p ${port} -k "" -c listen_addresses=127.0.0.1`, "start"], {
      ignoreOutput: true,
    });
    started = true;

    db = await connect(port, "postgres", "crm_p3_setup");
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
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmp3pg18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount >= 314, `expected >= 314 migrations, got ${applyRes.appliedCount}`);

    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [OWNER.app, OWNER.auth, OWNER.name],
    );
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed CRM Phase 3 full admin'
         from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
      [OWNER.app],
    );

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
        "insert into public.administrative_provinces (province_id, province_code, display_name) values ($1::uuid, 'CRMP3_PROV', 'Bắc Ninh')",
        [provinceId],
      );
      await db.query(
        "insert into public.industrial_parks (industrial_park_id, industrial_park_code, province_id, display_name, active) values ($1::uuid, 'CRMP3_PARK', $2::uuid, 'KCN Quế Võ III', true)",
        [parkId, provinceId],
      );
    }

    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, location_address, active)
       values ('PROJ_P3_FOX', 'Dự án Foxconn Phase3', 'Cổng số 2, KCN Quế Võ', true),
              ('PROJ_P3_GOER', 'Dự án Goertek Phase3', 'Cổng chính KCN Nam Sơn', true),
              ('PROJ_P3_INACTIVE', 'Dự án Đã Đóng', 'Cổng cũ', false)`,
    );
    await db.query(
      `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
       values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
       on conflict (labor_type_key) do update set active = true`,
    );

    teamId = nextUuid();
    pmRecId = nextUuid();
    pmActor = await seedUser("p3.pm", "PM Recruitment Phase3");
    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'CRMP3_REC_TEAM', 'Đội Tuyển dụng CRM P3', true)",
      [teamId],
    );
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'PM Recruitment Phase3', true)",
      [pmRecId],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values ($1::uuid, 'hrp', '2020-01-01', true)",
      [pmRecId],
    );
    await db.query(
      "insert into public.recruiter_team_memberships (recruiter_id, team_id, valid_from, is_current) values ($1::uuid, $2::uuid, '2020-01-01', true)",
      [pmRecId, teamId],
    );
    await db.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
      [pmActor.app, pmRecId],
    );
    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PROJ_P3_FOX', $1::uuid, '2026-01-01', true),
              ('PROJ_P3_GOER', $1::uuid, '2026-01-01', true),
              ('PROJ_P3_INACTIVE', $1::uuid, '2026-01-01', true)`,
      [pmRecId],
    );

    await rpcOn(
      db,
      "recruitment_post_create",
      [pmActor.auth, pmActor.app, JSON.stringify(makeBriefPayload("PROJ_P3_FOX", parkId, "Foxconn Bắc Ninh")), nextUuid()],
      ["uuid", "uuid", "jsonb", "text"],
    );
    await rpcOn(
      db,
      "recruitment_post_create",
      [
        pmActor.auth,
        pmActor.app,
        JSON.stringify(
          makeBriefPayload("PROJ_P3_GOER", parkId, "Goertek Vina", {
            compensation: { base_salary_vnd: "7200000", average_income_min_vnd: "10000000", average_income_max_vnd: "14500000" },
          }),
        ),
        nextUuid(),
      ],
      ["uuid", "uuid", "jsonb", "text"],
    );

    actors.agent1 = await seedUser("p3.agent1", "CSKH Agent Một", { withPerson: true });
    actors.agent2 = await seedUser("p3.agent2", "CSKH Agent Hai", { withPerson: true });
    actors.agent3 = await seedUser("p3.agent3", "CSKH Agent Ba", { withPerson: true });
    actors.agent4 = await seedUser("p3.agent4", "CSKH Agent Bốn", { withPerson: true });
    actors.manager = await seedUser("p3.manager", "CSKH Manager", { withPerson: true });
    actors.admin = await seedUser("p3.admin", "CRM Phase3 Admin", { withPerson: true });
    actors.bod = await seedUser("p3.bod", "BOD Viewer Phase3");
    actors.ungranted = await seedUser("p3.ungranted", "Internal Ungranted Phase3");

    agentGroupId = await createCrmGroupAndAssign("P3_AGENT_GRP", "P3 Agent Group", "CRM_AGENT", [
      actors.agent1,
      actors.agent2,
      actors.agent3,
      actors.agent4,
    ]);
    await createCrmGroupAndAssign("P3_MGR_GRP", "P3 Manager Group", "CRM_MANAGER", [actors.manager]);
    await createCrmGroupAndAssign("P3_ADMIN_GRP", "P3 Admin Group", "CRM_ADMIN", [actors.admin]);
    await createCrmGroupAndAssign("P3_BOD_GRP", "P3 BOD Group", "CRM_BOD_VIEWER", [actors.bod]);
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

  it("1. FORCE RLS & 0 table grants on 3 new tables + channel CRUD, OCC, token preservation & 25h Zalo refresh", async () => {
    const newTables = ["crm_channel_accounts", "crm_conversations", "crm_conversation_messages"];
    const { rows: tblRows } = await db.query(
      `select c.relname,
              c.relrowsecurity,
              c.relforcerowsecurity,
              (
                select count(*)::integer
                  from pg_catalog.pg_policy pol
                 where pol.polrelid = c.oid
                   and not (
                     pol.polcmd = 'r'
                     and exists (
                       select 1
                         from pg_catalog.pg_roles br
                        where br.rolname = 'bot_reporting_owner'
                          and pol.polroles = array[br.oid]
                     )
                   )
              ) as non_bot_policy_count,
              (
                select count(*)::integer
                  from pg_catalog.pg_policy pol
                 where pol.polrelid = c.oid
              ) as total_policy_count,
              pg_catalog.has_table_privilege('public', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as pub_priv,
              pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_priv,
              pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as auth_priv,
              pg_catalog.has_table_privilege('service_role', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as svc_priv
         from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public'
          and c.relname = any($1::text[])
        order by c.relname`,
      [newTables],
    );
    assert.equal(tblRows.length, 3);
    for (const row of tblRows) {
      assert.equal(row.relrowsecurity, true, `${row.relname} RLS enabled`);
      assert.equal(row.relforcerowsecurity, true, `${row.relname} FORCE RLS enabled`);
      assert.equal(row.non_bot_policy_count, 0, `${row.relname} 0 API/client policies`);
      if (row.relname === "crm_conversation_messages") {
        assert.equal(row.total_policy_count, 0, "crm_conversation_messages must have 0 policies total");
      }
      assert.equal(row.pub_priv, false);
      assert.equal(row.anon_priv, false);
      assert.equal(row.auth_priv, false);
      assert.equal(row.svc_priv, false);
    }

    await db.query("set role service_role");
    try {
      for (const tbl of newTables) {
        await assert.rejects(
          db.query(`select count(*) from public.${tbl}`),
          (err) => err?.code === "42501",
          `service_role direct SELECT on ${tbl} must raise 42501`,
        );
      }
    } finally {
      await db.query("reset role");
    }

    // RBAC: Agent, Manager, BOD, ungranted denied crm_upsert_channel_account_v1
    for (const denied of [actors.agent1, actors.manager, actors.bod, actors.ungranted]) {
      await expectRpcError(
        db,
        "crm_upsert_channel_account_v1",
        [
          denied.auth, denied.app, null, null, "ZALO_OA", "oa_denied", "Denied OA",
          "app_denied", null, null, null, null, null, null, null, true, nextIdem("ch_deny"),
        ],
        CASTS.upsertChannel,
        "PT403",
      );
    }

    // CRM_ADMIN creates expiring Zalo OA channel (expires in 2h -> picked up by 240m cron window)
    const expSoonIso = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const expRefreshIso = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString();
    const createZaloIdem = nextIdem("ch_zalo");
    const zaloRes = await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "ZALO_OA", ZALO_EXT_ID, "Zalo OA HRPartner Chính", ZALO_APP_ID, ZALO_BOT_APP_ID,
        CIPHER_ACCESS_1, CIPHER_REFRESH_1, expSoonIso, expRefreshIso,
        "zns_tpl_invite_01", "https://zalo.me/hrpartner", true, createZaloIdem,
      ],
      CASTS.upsertChannel,
    );
    assert.equal(zaloRes.replayed, false);
    assert.equal(zaloRes.channel_account.version, 1);
    assert.equal(zaloRes.channel_account.has_access_token, true);
    assert.equal(zaloRes.channel_account.has_refresh_token, true);
    assert.equal(JSON.stringify(zaloRes).includes(CIPHER_ACCESS_1), false, "upsert must never return ciphertext");
    assert.equal(JSON.stringify(zaloRes).includes(CIPHER_REFRESH_1), false, "upsert must never return ciphertext");
    zaloChannelId = zaloRes.channel_account.channel_account_id;

    // Idempotency replay & conflict
    const zaloReplay = await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "ZALO_OA", ZALO_EXT_ID, "Zalo OA HRPartner Chính", ZALO_APP_ID, ZALO_BOT_APP_ID,
        CIPHER_ACCESS_1, CIPHER_REFRESH_1, expSoonIso, expRefreshIso,
        "zns_tpl_invite_01", "https://zalo.me/hrpartner", true, createZaloIdem,
      ],
      CASTS.upsertChannel,
    );
    assert.equal(zaloReplay.replayed, true);
    assert.equal(zaloReplay.channel_account.channel_account_id, zaloChannelId);

    await expectRpcError(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "ZALO_OA", ZALO_EXT_ID, "Different Name", ZALO_APP_ID, ZALO_BOT_APP_ID,
        CIPHER_ACCESS_1, CIPHER_REFRESH_1, expSoonIso, expRefreshIso,
        "zns_tpl_invite_01", "https://zalo.me/hrpartner", true, createZaloIdem,
      ],
      CASTS.upsertChannel,
      "PT409",
    );

    // Duplicate (channel_kind, external_account_id) -> PT409
    await expectRpcError(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "ZALO_OA", ZALO_EXT_ID, "Duplicate OA", ZALO_APP_ID, null,
        null, null, null, null, null, null, true, nextIdem("ch_dup"),
      ],
      CASTS.upsertChannel,
      "PT409",
    );

    // Metadata update WITHOUT tokens preserves encrypted tokens + bumps version 1 -> 2
    const updatedZalo = await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app, zaloChannelId, 1,
        null, null, "Zalo OA HRPartner Chính (Updated)", null, ZALO_BOT_APP_ID,
        null, null, null, null, "zns_tpl_invite_02", "https://zalo.me/hrpartner", true, nextIdem("ch_upd"),
      ],
      CASTS.upsertChannel,
    );
    assert.equal(updatedZalo.channel_account.version, 2);
    assert.equal(updatedZalo.channel_account.display_name, "Zalo OA HRPartner Chính (Updated)");
    assert.equal(updatedZalo.channel_account.has_access_token, true);
    assert.equal(updatedZalo.channel_account.has_refresh_token, true);

    // Stale OCC version 1 -> PT409 VERSION_CONFLICT
    await expectRpcError(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app, zaloChannelId, 1,
        null, null, "Stale Edit", null, null,
        null, null, null, null, null, null, true, nextIdem("ch_occ"),
      ],
      CASTS.upsertChannel,
      "PT409",
      /VERSION_CONFLICT/,
    );

    // Create Facebook Page, a fresh 25h Zalo channel, and an inactive Zalo channel
    const fbRes = await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "FACEBOOK_PAGE", FB_EXT_ID, "Fanpage Tuyển Dụng HRPartner", FB_APP_ID, FB_BOT_APP_ID,
        CIPHER_FB_ACCESS, null, null, null, null, null, true, nextIdem("ch_fb"),
      ],
      CASTS.upsertChannel,
    );
    fbChannelId = fbRes.channel_account.channel_account_id;

    const expFreshIso = new Date(Date.now() + 25 * 60 * 60 * 1000).toISOString();
    const freshZaloRes = await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "ZALO_OA", "oa_hrp_fresh_002", "Zalo OA Fresh 25h", "zalo_app_fresh", null,
        "v1:ZnJlc2hfYWNjZXNz:t1", "v1:ZnJlc2hfcmVmcmVzaA==:t1", expFreshIso, expRefreshIso,
        null, null, true, nextIdem("ch_fresh"),
      ],
      CASTS.upsertChannel,
    );
    freshZaloChannelId = freshZaloRes.channel_account.channel_account_id;

    const inactiveRes = await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "ZALO_OA", "oa_hrp_inactive_003", "Zalo OA Đã Tắt", "zalo_app_off", null,
        "v1:aW5hY3RpdmVfYWNjZXNz:t1", "v1:aW5hY3RpdmVfcmVmcmVzaA==:t1", expSoonIso, expRefreshIso,
        null, null, false, nextIdem("ch_off"),
      ],
      CASTS.upsertChannel,
    );
    inactiveChannelId = inactiveRes.channel_account.channel_account_id;

    // crm_list_channel_accounts_v1: admin sees inactive + health metadata (NEVER ciphertext); agent sees active only & redacted admin fields
    const adminList = await rpcOn(db, "crm_list_channel_accounts_v1", [actors.admin.auth, actors.admin.app, true], CASTS.listChannels);
    assert.equal(adminList.is_admin_view, true);
    assert.equal(adminList.items.length, 4);
    const adminListJson = JSON.stringify(adminList);
    assert.equal(adminListJson.includes("encrypted_access_token"), false);
    assert.equal(adminListJson.includes("encrypted_refresh_token"), false);
    assert.equal(adminListJson.includes(CIPHER_ACCESS_1), false);
    assert.equal(adminListJson.includes(CIPHER_REFRESH_1), false);
    assert.equal(adminListJson.includes(CIPHER_FB_ACCESS), false);

    const agentList = await rpcOn(db, "crm_list_channel_accounts_v1", [actors.agent1.auth, actors.agent1.app, true], CASTS.listChannels);
    assert.equal(agentList.is_admin_view, false);
    assert.equal(agentList.items.length, 3, "non-admin never sees inactive channels even when include_inactive=true");
    assert.equal(agentList.items.every((item) => item.app_id === null && item.has_access_token === null), true);

    // Internal credentials lookup: verifies token preservation after metadata edit & 240m expiring filter
    const expiringCreds = await rpcOn(db, "crm_get_channel_credentials_internal_v1", [null, "ZALO_OA", null, 240], CASTS.getCredentials);
    assert.equal(expiringCreds.items.length, 1, "only active expiring Zalo OA channel returned");
    assert.equal(expiringCreds.items[0].channel_account_id, zaloChannelId);
    assert.equal(expiringCreds.items[0].encrypted_access_token, CIPHER_ACCESS_1, "metadata edit preserved access token");
    assert.equal(expiringCreds.items[0].encrypted_refresh_token, CIPHER_REFRESH_1, "metadata edit preserved refresh token");

    // Token refresh error preserves existing tokens & records error
    const errRes = await rpcOn(
      db,
      "crm_update_channel_token_refresh_v1",
      [zaloChannelId, null, null, null, null, "ZALO_OAUTH_RATE_LIMIT"],
      CASTS.updateTokenRefresh,
    );
    assert.equal(errRes.last_refresh_error, "ZALO_OAUTH_RATE_LIMIT");
    assert.equal(errRes.has_access_token, true);
    assert.equal(errRes.version, 3);

    // Token refresh success updates ciphertext, clears error, sets 25h expiry so no longer expiring
    const next25hIso = new Date(Date.now() + 25 * 60 * 60 * 1000).toISOString();
    const refRes = await rpcOn(
      db,
      "crm_update_channel_token_refresh_v1",
      [zaloChannelId, CIPHER_ACCESS_2, CIPHER_REFRESH_2, next25hIso, expRefreshIso, null],
      CASTS.updateTokenRefresh,
    );
    assert.equal(refRes.last_refresh_error, null);
    assert.equal(refRes.version, 4);
    assert.ok(refRes.last_refreshed_at);

    const afterRefreshExpiring = await rpcOn(db, "crm_get_channel_credentials_internal_v1", [null, "ZALO_OA", null, 240], CASTS.getCredentials);
    assert.equal(afterRefreshExpiring.items.length, 0, "refreshed 25h token no longer in expiring window");

    const refreshedCred = await rpcOn(db, "crm_get_channel_credentials_internal_v1", [zaloChannelId, null, null, null], CASTS.getCredentials);
    assert.equal(refreshedCred.items[0].encrypted_access_token, CIPHER_ACCESS_2);
    assert.equal(refreshedCred.items[0].encrypted_refresh_token, CIPHER_REFRESH_2);
    assert.ok(freshZaloChannelId && inactiveChannelId);
  });

  it("2. Webhook idempotency, append-only trigger, echo discrimination & hard phone redaction (with CCCD safety)", async () => {
    // Inactive channel webhook -> cleanly ignored, 0 rows
    const ignored = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      ["ZALO_OA", "oa_hrp_inactive_003", "zuser_off_1", "INBOUND_CUSTOMER", "TEXT", "z_off_1", "Alo", "{}", "Khách Off", null, null, null, null, null],
      CASTS.ingestWebhook,
    );
    assert.equal(ignored.ignored, true);
    assert.equal(ignored.reason, "CHANNEL_INACTIVE");

    // Inbound customer with BOTH phone numbers & 12-digit CCCD (plus phone inside attachment_meta)
    const customerName = "Nguyễn Thị Redact";
    const customerPhone1 = "0912345678";
    const customerPhone2 = "0987654321";
    const customerCccd = "038095012345";
    const inboundBody = `Em muốn ứng tuyển, gọi ${customerPhone1.slice(0, 4)} ${customerPhone1.slice(4, 7)} ${customerPhone1.slice(7)} hoặc +84.987-654-321, CCCD ${customerCccd}`;
    knownPiiTokens.add(customerName);
    knownPiiTokens.add(customerPhone1);
    knownPiiTokens.add(customerPhone2);
    knownPiiTokens.add(customerCccd);

    const in1 = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_redact_01", "INBOUND_CUSTOMER", "TEXT", "z_msg_redact_1",
        inboundBody, JSON.stringify({ phone: customerPhone1, nested: { sdt: customerPhone2, keep: "ok" } }),
        customerName, null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(in1.deduplicated, false);
    assert.equal(in1.has_phone, true);
    assert.equal(in1.phone_captured, true);
    assert.equal(in1.extracted_phone_normalized, customerPhone1);
    assert.equal(in1.needs_human_attention, true);
    assert.ok(in1.care_cycle_id, "capturing phone auto-opens QUEUED care cycle");

    // Duplicate webhook retry on (conversation_id, provider_msg_id) -> deduplicated: true, 0 duplicate rows
    const in1Dup = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_redact_01", "INBOUND_CUSTOMER", "TEXT", "z_msg_redact_1",
        inboundBody, "{}", customerName, null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(in1Dup.deduplicated, true);
    assert.equal(in1Dup.echo_upgraded, false);
    assert.equal(in1Dup.message_id, in1.message_id);

    const { rows: [cntRow] } = await db.query(
      "select count(*)::integer as cnt from public.crm_conversation_messages where conversation_id = $1::uuid",
      [in1.conversation_id],
    );
    assert.equal(cntRow.cnt, 1, "duplicate webhook retry inserted zero extra rows");

    // Unified Pool MINE-only: unassigned CRM_AGENT sees empty CLAIMABLE_QUEUE & PT403 on unassigned thread
    const agentQueue = await rpcOn(
      db,
      "crm_list_conversations_v1",
      [actors.agent1.auth, actors.agent1.app, "CLAIMABLE_QUEUE", "ZALO_OA", null, false, null, 1, 20],
      CASTS.listConversations,
    );
    assert.deepEqual(agentQueue.items, []);
    assert.equal(agentQueue.bucket_counts.claimable_queue, 0);

    for (const term of ["3456", "5678"]) {
      const blockedSearch = await rpcOn(
        db,
        "crm_list_conversations_v1",
        [actors.agent1.auth, actors.agent1.app, "CLAIMABLE_QUEUE", null, null, false, term, 1, 20],
        CASTS.listConversations,
      );
      assert.equal(blockedSearch.items.some((i) => i.conversation_id === in1.conversation_id), false, `agent CLAIMABLE_QUEUE search "${term}" hidden`);
    }

    await expectRpcError(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent1.auth, actors.agent1.app, in1.conversation_id, null, null, 60],
      CASTS.getThread,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // Manager & Admin see conversation in CLAIMABLE_QUEUE and unmasked values in thread
    for (const priv of [actors.manager, actors.admin]) {
      const privQueue = await rpcOn(
        db,
        "crm_list_conversations_v1",
        [priv.auth, priv.app, "CLAIMABLE_QUEUE", "ZALO_OA", null, false, null, 1, 20],
        CASTS.listConversations,
      );
      const qItem = privQueue.items.find((i) => i.conversation_id === in1.conversation_id);
      assert.ok(qItem, "manager/admin sees conversation in CLAIMABLE_QUEUE");
      assert.equal(qItem.phone_masked, false);
      assert.equal(qItem.primary_phone, customerPhone1);

      const privThread = await rpcOn(
        db,
        "crm_get_conversation_thread_v1",
        [priv.auth, priv.app, in1.conversation_id, null, null, 60],
        CASTS.getThread,
      );
      assert.equal(privThread.phone_masked, false);
      assert.equal(privThread.contact.primary_phone, customerPhone1);
      assert.equal(privThread.messages[0].body_text, inboundBody);
      assert.equal(privThread.messages[0].extracted_phone_normalized, customerPhone1);
    }

    // Agent 1 CLAIM denied PT403; Manager assigns conversation to Agent 1 -> unmasked for Agent 1, PT403 for Agent 2
    await expectRpcError(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.agent1.auth, actors.agent1.app, "CLAIM", in1.conversation_id, null, null, nextIdem("clm_red_deny")],
      CASTS.assignOrClaimConv,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    const assigned = await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", in1.conversation_id, actors.agent1.app, "Giao hội thoại cho Agent 1", nextIdem("clm_red")],
      CASTS.assignOrClaimConv,
    );
    assert.equal(assigned.claimed, true);
    assert.equal(assigned.handover_mode, "HUMAN_TALKING");

    const agent1Unmasked = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent1.auth, actors.agent1.app, in1.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.equal(agent1Unmasked.phone_masked, false);
    assert.equal(agent1Unmasked.contact.primary_phone, customerPhone1);
    assert.equal(agent1Unmasked.messages[0].body_text, inboundBody);

    await expectRpcError(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent2.auth, actors.agent2.app, in1.conversation_id, null, null, 60],
      CASTS.getThread,
      "PT403",
    );

    // Outbound agent message (SENT) -> append-only trigger tests + BI echo upgrade SENT -> DELIVERED
    const outAgent = await rpcOn(
      db,
      "crm_record_outbound_message_v1",
      [
        actors.agent1.auth, actors.agent1.app, in1.conversation_id, null, null, zaloChannelId,
        "OUTBOUND_AGENT", "TEXT", "Chào chị, em hỗ trợ phỏng vấn ngay nhé!", "z_out_agent_01",
        "{}", "SENT", null, nextIdem("out_ag1"),
      ],
      CASTS.recordOutbound,
    );
    assert.equal(outAgent.delivery_status, "SENT");
    assert.ok(outAgent.message_id);

    // Append-only trigger blocks DELETE and body UPDATE, allows SENT -> DELIVERED (via echo) & SENT -> FAILED
    await assert.rejects(
      db.query("delete from public.crm_conversation_messages where message_id = $1::uuid", [outAgent.message_id]),
      (err) => err?.code === "42501" && /CRM_CONVERSATION_MESSAGE_IMMUTABLE/.test(err.message),
      "DELETE on crm_conversation_messages must be blocked",
    );
    await assert.rejects(
      db.query("update public.crm_conversation_messages set body_text = 'tampered' where message_id = $1::uuid", [outAgent.message_id]),
      (err) => err?.code === "42501" && /CRM_CONVERSATION_MESSAGE_IMMUTABLE/.test(err.message),
      "UPDATE body_text on crm_conversation_messages must be blocked",
    );

    // BI CRM echo upgrades SENT -> DELIVERED idempotently
    const echo1 = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_redact_01", "OUTBOUND_AGENT", "TEXT", "z_out_agent_01",
        "Chào chị, em hỗ trợ phỏng vấn ngay nhé!", "{}", null, null, null, null, ZALO_APP_ID, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(echo1.deduplicated, true);
    assert.equal(echo1.echo_upgraded, true);
    assert.equal(echo1.message_id, outAgent.message_id);

    const echo1Again = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_redact_01", "OUTBOUND_BOT", "TEXT", "z_out_agent_01",
        "Chào chị, em hỗ trợ phỏng vấn ngay nhé!", "{}", null, null, null, null, ZALO_APP_ID, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(echo1Again.deduplicated, true);
    assert.equal(echo1Again.echo_upgraded, false);

    // Once DELIVERED, even delivery_status cannot be mutated again
    await assert.rejects(
      db.query("update public.crm_conversation_messages set delivery_status = 'FAILED' where message_id = $1::uuid", [outAgent.message_id]),
      (err) => err?.code === "42501" && /CRM_CONVERSATION_MESSAGE_IMMUTABLE/.test(err.message),
      "DELIVERED -> FAILED transition must be blocked by append-only trigger",
    );

    // Verify SENT -> FAILED is allowed by append-only trigger
    const outZns = await rpcOn(
      db,
      "crm_record_outbound_message_v1",
      [
        actors.agent1.auth, actors.agent1.app, in1.conversation_id, null, null, zaloChannelId,
        "OUTBOUND_ZNS", "ZNS_INVITE", "Mời kết nối Zalo OA", "z_out_zns_01",
        "{}", "SENT", null, nextIdem("out_zns1"),
      ],
      CASTS.recordOutbound,
    );
    const outSentToFail = await rpcOn(
      db,
      "crm_record_outbound_message_v1",
      [
        actors.agent1.auth, actors.agent1.app, in1.conversation_id, null, null, zaloChannelId,
        "OUTBOUND_AGENT", "TEXT", "Tin nhắn kiểm tra SENT->FAILED", "z_out_fail_probe",
        "{}", "SENT", null, nextIdem("out_fail_probe"),
      ],
      CASTS.recordOutbound,
    );
    await db.query(
      "update public.crm_conversation_messages set delivery_status = 'FAILED', error_code = 'ZALO_201' where message_id = $1::uuid",
      [outSentToFail.message_id],
    );
    const echoZns = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_redact_01", "OUTBOUND_BOT", "ZNS_INVITE", "z_out_zns_01",
        "Mời kết nối Zalo OA", "{}", null, null, null, null, ZALO_APP_ID, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(echoZns.deduplicated, true);
    assert.equal(echoZns.echo_upgraded, true);
    assert.equal(echoZns.message_id, outZns.message_id);

    // Customer sends follow-up while HUMAN_TALKING -> sets waiting_agent_reply_since & unread_count = 1
    await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_redact_01", "INBOUND_CUSTOMER", "TEXT", "z_msg_redact_2",
        "Chị gửi lịch giúp em nhé", "{}", customerName, null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    const beforeBotEcho = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent1.auth, actors.agent1.app, in1.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.ok(beforeBotEcho.conversation.waiting_agent_reply_since, "customer follow-up sets waiting_agent_reply_since");
    assert.equal(beforeBotEcho.conversation.unread_count, 1);
    assert.equal(beforeBotEcho.conversation.handover_mode, "HUMAN_TALKING");

    // Bot n8n echo (different echo_app_id & new provider_msg_id) -> stored as OUTBOUND_BOT ('Bot Trợ lý OA')
    // and MUST NOT clear waiting_agent_reply_since or unread_count on HUMAN_TALKING!
    const botEcho = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_redact_01", "OUTBOUND_BOT", "TEXT", "z_bot_n8n_echo_1",
        "Bot tự động: cảm ơn anh/chị đã nhắn tin!", "{}", null, null, null, null, ZALO_BOT_APP_ID, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(botEcho.deduplicated, false);
    assert.equal(botEcho.sender_kind, "OUTBOUND_BOT");
    assert.equal(botEcho.effective_handover_mode, "HUMAN_TALKING");

    const afterBotEcho = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent1.auth, actors.agent1.app, in1.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.equal(
      afterBotEcho.conversation.waiting_agent_reply_since,
      beforeBotEcho.conversation.waiting_agent_reply_since,
      "OUTBOUND_BOT echo must NOT clear waiting_agent_reply_since on HUMAN_TALKING",
    );
    assert.equal(afterBotEcho.conversation.unread_count, 1, "OUTBOUND_BOT echo must NOT reset unread_count");
    assert.equal(afterBotEcho.conversation.handover_mode, "HUMAN_TALKING");
    const botMsg = afterBotEcho.messages.find((m) => m.message_id === botEcho.message_id);
    assert.equal(botMsg.sender_kind, "OUTBOUND_BOT");
    assert.equal(botMsg.sender_display_name, "Bot Trợ lý OA");
    assert.equal(botMsg.attachment_meta.echo_app_id, ZALO_BOT_APP_ID);
  });

  it("3. Assign & Claim with has_phone = false (15m handover -> 30m outbound extend, unread/SLA reset) + phone-only ZNS invite", async () => {
    const fbCustomerName = "Trần Minh Không SĐT";
    knownPiiTokens.add(fbCustomerName);

    // 1st turn on Facebook Page (no phone) -> 24h free window, 7d API window, BOT_ACTIVE
    const fbIn1 = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "FACEBOOK_PAGE", FB_EXT_ID, "psid_nophone_01", "INBOUND_CUSTOMER", "TEXT", "fb_m_1",
        "Cho em hỏi công việc ở Bắc Ninh ạ", "{}", fbCustomerName, null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(fbIn1.has_phone, false);
    assert.equal(fbIn1.care_cycle_id, null);
    assert.equal(fbIn1.needs_human_attention, false);

    // 2nd turn without phone -> triggers needs_human_attention = true
    const fbIn2 = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "FACEBOOK_PAGE", FB_EXT_ID, "psid_nophone_01", "INBOUND_CUSTOMER", "TEXT", "fb_m_2",
        "Lương tháng bao nhiêu ạ?", "{}", fbCustomerName, null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(fbIn2.has_phone, false);
    assert.equal(fbIn2.needs_human_attention, true);

    // Manager assigns 0-phone conversation to Agent 2 -> auto-creates open ASSIGNED care_cycle, 15m HUMAN_TALKING
    const beforeAssignMs = Date.now();
    const assigned = await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", fbIn1.conversation_id, actors.agent2.app, "Tư vấn FB", nextIdem("asg_nophone")],
      CASTS.assignOrClaimConv,
    );
    assert.equal(assigned.claimed, true);
    assert.equal(assigned.has_phone, false);
    assert.equal(assigned.queue_state, "ASSIGNED");
    assert.equal(assigned.stage, "CONTACTING");
    assert.equal(assigned.assigned_app_user_id, actors.agent2.app);
    assert.equal(assigned.handover_mode, "HUMAN_TALKING");
    assert.ok(assigned.care_cycle_id, "ASSIGN on 0-phone conversation must create open care_cycle");
    const handover15mDelta = new Date(assigned.human_active_until).getTime() - beforeAssignMs;
    assert.ok(handover15mDelta >= 14 * 60 * 1000 && handover15mDelta <= 16 * 60 * 1000, `expected ~15m handover, got ${handover15mDelta}ms`);

    // Phase 1/2 RPC compatibility on 0-phone social contact
    const detail = await rpcOn(db, "crm_get_care_cycle_detail_v1", [actors.agent2.auth, actors.agent2.app, assigned.care_cycle_id], CASTS.cycleDetail);
    assert.equal(detail.cycle.care_cycle_id, assigned.care_cycle_id);
    assert.deepEqual(detail.phones, []);

    // Agent 2 replies -> extends human_active_until to ~30m, resets unread_count = 0, clears waiting_agent_reply_since, sets first_agent_reply_at
    const beforeReplyMs = Date.now();
    const reply1 = await rpcOn(
      db,
      "crm_record_outbound_message_v1",
      [
        actors.agent2.auth, actors.agent2.app, fbIn1.conversation_id, null, null, fbChannelId,
        "OUTBOUND_AGENT", "TEXT", "Chào anh Minh, thu nhập 9.5 - 13 triệu/tháng ạ!", "fb_out_1",
        "{}", "SENT", null, nextIdem("fb_rep1"),
      ],
      CASTS.recordOutbound,
    );
    const handover30mDelta = new Date(reply1.human_active_until).getTime() - beforeReplyMs;
    assert.ok(handover30mDelta >= 29 * 60 * 1000 && handover30mDelta <= 31 * 60 * 1000, `expected ~30m handover, got ${handover30mDelta}ms`);

    const threadAfterReply = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent2.auth, actors.agent2.app, fbIn1.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.equal(threadAfterReply.conversation.unread_count, 0);
    assert.equal(threadAfterReply.conversation.waiting_agent_reply_since, null);
    assert.ok(threadAfterReply.conversation.first_agent_reply_at);
    assert.equal(threadAfterReply.free_window_open, true);
    assert.equal(threadAfterReply.api_window_open, true);
    assert.equal(threadAfterReply.human_active, true);

    // Verify phone-only manual lead returns conversation: null on thread lookup & accepts OUTBOUND_ZNS
    const znsOnlyPhone = "0977111999";
    const znsOnlyName = "Phạm Văn PhoneOnly";
    knownPiiTokens.add(znsOnlyPhone);
    knownPiiTokens.add(znsOnlyName);
    const manualLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent2.auth, actors.agent2.app, znsOnlyName, znsOnlyPhone, "MANUAL", null,
        "PROJ_P3_FOX", parkId, provinceId, "Phone only lead", null, null, null, true, false, nextIdem("man_zns"),
      ],
      CASTS.createManual,
    );
    const nullConvThread = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent2.auth, actors.agent2.app, null, manualLead.care_cycle_id, null, 60],
      CASTS.getThread,
    );
    assert.equal(nullConvThread.conversation, null, "phone-only lead has null conversation for ZNS Invite CTA");
    assert.equal(nullConvThread.contact.primary_phone, znsOnlyPhone);

    const znsSent = await rpcOn(
      db,
      "crm_record_outbound_message_v1",
      [
        actors.agent2.auth, actors.agent2.app, null, manualLead.care_cycle_id, null, zaloChannelId,
        "OUTBOUND_ZNS", "ZNS_INVITE", "Mời anh kết nối Zalo OA HRPartner", "zns_phoneonly_1",
        JSON.stringify({ tracking_id: `cycle_${manualLead.care_cycle_id}` }), "SENT", null, nextIdem("zns_po"),
      ],
      CASTS.recordOutbound,
    );
    assert.equal(znsSent.conversation_id, null);
    assert.ok(znsSent.attempt_id, "OUTBOUND_ZNS logs crm_contact_attempts for phone-only lead");
  });

  it("4. Auto phone extraction & dynamic protection merge + manual crm_attach_phone_to_social_contact_v1", async () => {
    // Seed Agent 1's existing protected lead (phone 0933111222)
    const protPhone = "0933111222";
    const protName = "Lê Thị Protected Auto";
    knownPiiTokens.add(protPhone);
    knownPiiTokens.add(protName);
    const existingLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, protName, protPhone, "MANUAL", null,
        "PROJ_P3_FOX", parkId, provinceId, "Protected owner Agent1", null, null, null, true, false, nextIdem("man_prot1"),
      ],
      CASTS.createManual,
    );
    // Backdate last_meaningful_touch_at to 1h ago so we prove webhook auto-merge refreshes it
    await db.query(
      "update public.crm_care_cycles set last_meaningful_touch_at = now() - interval '1 hour', has_new_inbound_touch = false where care_cycle_id = $1::uuid",
      [existingLead.care_cycle_id],
    );
    const { rows: [beforeCycle] } = await db.query(
      "select last_meaningful_touch_at from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [existingLead.care_cycle_id],
    );

    // Social user chats first without phone (creates stub contact + conversation)
    const socialIn1 = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_automerge_01", "INBOUND_CUSTOMER", "TEXT", "z_am_1",
        "Chào shop em muốn hỏi việc", "{}", "Lê Thị Zalo", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(socialIn1.has_phone, false);
    assert.notEqual(socialIn1.contact_id, existingLead.contact_id);

    // SEC-12: Unverified free-text phone matching an active ASSIGNED contact stays isolated & flags needs_human_attention
    const socialInFreeText = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_automerge_01", "INBOUND_CUSTOMER", "TEXT", "z_am_2_ft",
        "Số em là 0933.111.222 gọi em nhé", "{}", "Lê Thị Zalo", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(socialInFreeText.merged_contact, false, "unverified free-text phone must NOT hijack active ASSIGNED contact");
    assert.equal(socialInFreeText.phone_captured, false);
    assert.notEqual(socialInFreeText.contact_id, existingLead.contact_id);

    // Verified explicit phone widget (p_explicit_phone) auto-merges into Agent 1's contact & cycle!
    const socialIn2 = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_automerge_01", "INBOUND_CUSTOMER", "TEXT", "z_am_2",
        "Đã chia sẻ số điện thoại xác thực", "{}", "Lê Thị Zalo", null, "0933111222", null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(socialIn2.merged_contact, true);
    assert.equal(socialIn2.phone_captured, true);
    assert.equal(socialIn2.has_phone, true);
    assert.equal(socialIn2.contact_id, existingLead.contact_id, "conversation re-linked to Agent 1 contact");
    assert.equal(socialIn2.care_cycle_id, existingLead.care_cycle_id, "conversation re-linked to Agent 1 cycle");

    const { rows: [afterCycle] } = await db.query(
      "select assigned_app_user_id::text, has_new_inbound_touch, last_meaningful_touch_at from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [existingLead.care_cycle_id],
    );
    assert.equal(afterCycle.assigned_app_user_id, actors.agent1.app);
    assert.equal(afterCycle.has_new_inbound_touch, true);
    assert.ok(new Date(afterCycle.last_meaningful_touch_at).getTime() > new Date(beforeCycle.last_meaningful_touch_at).getTime());

    const { rows: [phoneOwnerCount] } = await db.query(
      "select count(*)::integer as cnt from public.crm_contact_phones where phone_normalized = $1 and active = true",
      [protPhone],
    );
    assert.equal(phoneOwnerCount.cnt, 1, "zero duplicate contact_phone rows for auto-merged phone");

    // Manual attach: (a) brand-new phone on 0-phone social conversation assigned to Agent 2
    const brandNewPhone = "0944555666";
    knownPiiTokens.add(brandNewPhone);
    const fbConv = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "FACEBOOK_PAGE", FB_EXT_ID, "psid_attach_new_01", "INBOUND_CUSTOMER", "TEXT", "fb_att_1",
        "Em muốn tư vấn", "{}", "Hoàng Văn AttachNew", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    knownPiiTokens.add("Hoàng Văn AttachNew");
    await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", fbConv.conversation_id, actors.agent2.app, null, nextIdem("asg_att1")],
      CASTS.assignOrClaimConv,
    );
    // Agent 1 forbidden from attaching phone to Agent 2's conversation
    await expectRpcError(
      db,
      "crm_attach_phone_to_social_contact_v1",
      [actors.agent1.auth, actors.agent1.app, fbConv.conversation_id, brandNewPhone, false, nextIdem("att_deny")],
      CASTS.attachPhone,
      "PT403",
    );
    const attIdem = nextIdem("att_new");
    const attNew = await rpcOn(
      db,
      "crm_attach_phone_to_social_contact_v1",
      [actors.agent2.auth, actors.agent2.app, fbConv.conversation_id, "0944-555-666", false, attIdem],
      CASTS.attachPhone,
    );
    assert.equal(attNew.replayed, false);
    assert.equal(attNew.merged_contact, false);
    assert.equal(attNew.has_phone, true);
    assert.equal(attNew.phone_normalized, brandNewPhone);
    const attReplay = await rpcOn(
      db,
      "crm_attach_phone_to_social_contact_v1",
      [actors.agent2.auth, actors.agent2.app, fbConv.conversation_id, "0944-555-666", false, attIdem],
      CASTS.attachPhone,
    );
    assert.equal(attReplay.replayed, true);

    // Manual attach: (b) protected owner merge -> respects Agent 1's active dynamic protection window
    const protPhone2 = "0933777888";
    knownPiiTokens.add(protPhone2);
    const agent1ProtLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Vũ Thị Protected Manual", protPhone2, "MANUAL", null,
        "PROJ_P3_FOX", parkId, provinceId, "Protected manual", null, null, null, true, false, nextIdem("man_prot2"),
      ],
      CASTS.createManual,
    );
    knownPiiTokens.add("Vũ Thị Protected Manual");

    const agent2Social = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_manual_prot_01", "INBOUND_CUSTOMER", "TEXT", "z_mp_1",
        "Em cần tư vấn việc làm", "{}", "Vũ Thị Zalo", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    const agent2Asg = await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", agent2Social.conversation_id, actors.agent2.app, null, nextIdem("asg_mp")],
      CASTS.assignOrClaimConv,
    );
    const attProt = await rpcOn(
      db,
      "crm_attach_phone_to_social_contact_v1",
      [actors.agent2.auth, actors.agent2.app, agent2Social.conversation_id, protPhone2, false, nextIdem("att_prot")],
      CASTS.attachPhone,
    );
    assert.equal(attProt.merged_contact, true);
    assert.equal(attProt.reassigned_to_protected_owner, true);
    assert.equal(attProt.contact_id, agent1ProtLead.contact_id);
    assert.equal(attProt.care_cycle_id, agent1ProtLead.care_cycle_id);
    assert.equal(attProt.assigned_app_user_id, actors.agent1.app, "must preserve Agent 1 inside dynamic protection window");

    // Verify stub cycle closed cleanly as MERGED_INTO_EXISTING_CONTACT
    const { rows: [stubCycle] } = await db.query(
      "select queue_state, close_reason_code from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [agent2Asg.care_cycle_id],
    );
    assert.equal(stubCycle.queue_state, "CLOSED");
    assert.equal(stubCycle.close_reason_code, "MERGED_INTO_EXISTING_CONTACT");

    // Manual attach: (b2) expired protection window transfers cycle to current conversation owner (Agent 2)
    const expiredPhone = "0933888999";
    knownPiiTokens.add(expiredPhone);
    const expiredLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Đỗ Văn ExpiredProt", expiredPhone, "MANUAL", null,
        "PROJ_P3_FOX", parkId, provinceId, "Expired protection", null, null, null, true, false, nextIdem("man_exp"),
      ],
      CASTS.createManual,
    );
    knownPiiTokens.add("Đỗ Văn ExpiredProt");
    await db.query(
      "update public.crm_care_cycles set assigned_at = now() - interval '30 days', last_meaningful_touch_at = now() - interval '30 days' where care_cycle_id = $1::uuid",
      [expiredLead.care_cycle_id],
    );
    const agent2ExpSocial = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_expired_prot_01", "INBOUND_CUSTOMER", "TEXT", "z_ep_1",
        "Em cần tư vấn việc làm gấp", "{}", "Đỗ Văn Zalo", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", agent2ExpSocial.conversation_id, actors.agent2.app, null, nextIdem("asg_ep")],
      CASTS.assignOrClaimConv,
    );
    const attExp = await rpcOn(
      db,
      "crm_attach_phone_to_social_contact_v1",
      [actors.agent2.auth, actors.agent2.app, agent2ExpSocial.conversation_id, expiredPhone, false, nextIdem("att_ep")],
      CASTS.attachPhone,
    );
    assert.equal(attExp.merged_contact, true);
    assert.equal(attExp.reassigned_to_protected_owner, false);
    assert.equal(attExp.assigned_app_user_id, actors.agent2.app, "expired protection window must transfer cycle to Agent 2");

    // Manual attach: (c) shared phone flag attaches without merging into Agent 1's contact
    const sharedSocial = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "FACEBOOK_PAGE", FB_EXT_ID, "psid_shared_phone_01", "INBOUND_CUSTOMER", "TEXT", "fb_sh_1",
        "Dùng chung máy vợ", "{}", "Đặng Văn ChungMáy", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    knownPiiTokens.add("Đặng Văn ChungMáy");
    await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", sharedSocial.conversation_id, actors.agent2.app, null, nextIdem("asg_sh")],
      CASTS.assignOrClaimConv,
    );
    // SEC-10: Non-manager cannot set is_shared_phone=true across another contact's phone; Manager can
    await expectRpcError(
      db,
      "crm_attach_phone_to_social_contact_v1",
      [actors.agent2.auth, actors.agent2.app, sharedSocial.conversation_id, protPhone2, true, nextIdem("att_sh_deny")],
      CASTS.attachPhone,
      "PT403",
    );
    const attShared = await rpcOn(
      db,
      "crm_attach_phone_to_social_contact_v1",
      [actors.manager.auth, actors.manager.app, sharedSocial.conversation_id, protPhone2, true, nextIdem("att_sh")],
      CASTS.attachPhone,
    );
    assert.equal(attShared.merged_contact, false);
    assert.equal(attShared.is_shared_phone, true);
    assert.equal(attShared.contact_id, sharedSocial.contact_id);
  });

  it("5. SLA > 10m alert (`sla_breached` & `only_sla_breached`) and dynamic quick replies from active briefs", async () => {
    // Create an SLA-breached conversation (waiting_agent_reply_since = now() - 12m) assigned to Agent 3
    const slaConv = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_sla_breach_01", "INBOUND_CUSTOMER", "TEXT", "z_sla_1",
        "Nhân viên tư vấn ơi phản hồi em với", "{}", "Bùi Thị SLA", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    knownPiiTokens.add("Bùi Thị SLA");
    await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", slaConv.conversation_id, actors.agent3.app, null, nextIdem("asg_sla")],
      CASTS.assignOrClaimConv,
    );
    await db.query(
      "update public.crm_conversations set waiting_agent_reply_since = now() - interval '12 minutes' where conversation_id = $1::uuid",
      [slaConv.conversation_id],
    );

    const mgrSlaList = await rpcOn(
      db,
      "crm_list_conversations_v1",
      [actors.manager.auth, actors.manager.app, "HUMAN_ACTIVE", null, null, true, null, 1, 20],
      CASTS.listConversations,
    );
    assert.ok(mgrSlaList.items.length >= 1);
    assert.equal(mgrSlaList.items.every((i) => i.sla_breached === true), true, "only_sla_breached=true returns only breached items");
    assert.equal(mgrSlaList.items.some((i) => i.conversation_id === slaConv.conversation_id), true);
    assert.ok(mgrSlaList.bucket_counts.sla_breached >= 1);

    const slaThread = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent3.auth, actors.agent3.app, slaConv.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.equal(slaThread.sla_breached, true);

    // Dynamic Quick Replies from active published recruitment_project_briefs
    const allReplies = await rpcOn(db, "crm_list_quick_replies_v1", [actors.agent1.auth, actors.agent1.app, null], CASTS.listQuickReplies);
    assert.equal(allReplies.items.length, 2, "only active projects with published briefs returned");
    assert.equal(allReplies.items.some((p) => p.project_id === "PROJ_P3_INACTIVE"), false);

    const foxReplies = await rpcOn(db, "crm_list_quick_replies_v1", [actors.agent1.auth, actors.agent1.app, "PROJ_P3_FOX"], CASTS.listQuickReplies);
    assert.equal(foxReplies.items.length, 1);
    const commands = foxReplies.items[0].snippets.map((s) => s.command);
    assert.deepEqual(commands, ["/luong", "/phucap", "/ca", "/hoso", "/cong"]);
    assert.ok(foxReplies.items[0].snippets[0].body.includes("6,800,000"), "/luong includes formatted base salary");
    assert.ok(foxReplies.items[0].snippets[1].body.includes("500,000"), "/phucap includes attendance bonus");
    assert.ok(foxReplies.items[0].snippets[2].body.includes("2 ca"), "/ca includes shift pattern");
    assert.ok(foxReplies.items[0].snippets[3].body.includes("CCCD gốc"), "/hoso includes required docs");
    assert.ok(foxReplies.items[0].snippets[4].body.includes("Cổng số 2"), "/cong includes project gate address");
  });

  it("6. Real PG18 multi-connection 4-way concurrent CLAIM (same conversation + pool SKIP LOCKED): exact 1 winner, 0 40P01, 0 23505", async () => {
    const mgrRace2 = await seedUser("p3.mgr2", "P3 Manager 2", { withPerson: true });
    await createCrmGroupAndAssign("P3_MGR2_GRP", "P3 Manager Group 2", "CRM_MANAGER", [mgrRace2]);
    const raceManagers = [actors.manager, actors.admin, OWNER, mgrRace2];
    const raceClients = await Promise.all(
      raceManagers.map((_, idx) => connect(port, "postgres", `crm_p3_race_${idx + 1}`)),
    );
    clients.push(...raceClients);

    // (A) 4-way concurrent CLAIM on the EXACT SAME unassigned conversation (CRM_AGENT denied PT403)
    const targetConv = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_race_same_01", "INBOUND_CUSTOMER", "TEXT", "z_race_same_1",
        "Em muốn gặp nhân viên tư vấn ngay", "{}", "Ứng Viên Race Same", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    knownPiiTokens.add("Ứng Viên Race Same");
    assert.equal(targetConv.needs_human_attention, true);

    await expectRpcError(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.agent1.auth, actors.agent1.app, "CLAIM", targetConv.conversation_id, null, null, nextIdem("race_ag_deny")],
      CASTS.assignOrClaimConv,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    const sameSettled = await Promise.allSettled(
      raceManagers.map((actor, idx) =>
        rpcOn(
          raceClients[idx],
          "crm_assign_or_claim_conversation_v1",
          [actor.auth, actor.app, "CLAIM", targetConv.conversation_id, null, null, nextIdem(`race_same_${idx}`)],
          CASTS.assignOrClaimConv,
        ),
      ),
    );
    const sameWinners = sameSettled.filter((r) => r.status === "fulfilled" && r.value?.claimed === true);
    const sameErrors = sameSettled.filter((r) => r.status === "rejected").map((r) => r.reason);

    assert.equal(sameWinners.length, 1, `expected exact 1 winner on same conversation, got ${sameWinners.length}`);
    assert.equal(sameErrors.length, 3, `expected 3 losers, got ${sameErrors.length}`);
    for (const err of sameErrors) {
      assert.notEqual(err?.code, "40P01", "zero deadlocks allowed");
      assert.notEqual(err?.code, "23505", "zero unique violations allowed");
      assert.equal(err?.code, "PT409", `expected PT409 on loser, got ${err?.code}: ${err?.message}`);
    }

    const { rows: openRaceCycles } = await db.query(
      "select care_cycle_id::text, assigned_app_user_id::text from public.crm_care_cycles where contact_id = $1::uuid and queue_state = 'ASSIGNED'",
      [targetConv.contact_id],
    );
    assert.equal(openRaceCycles.length, 1);
    assert.equal(openRaceCycles[0].assigned_app_user_id, sameWinners[0].value.assigned_app_user_id);

    // (B) Ensure pool is clean, then seed 1 claimable conversation & run 4-way concurrent pool CLAIM (p_conversation_id = null)
    // First drain any leftover claimable conversations (e.g. none left unassigned, verify via query)
    const { rows: leftoverClaimable } = await db.query(
      `select cv.conversation_id::text
         from public.crm_conversations cv
         left join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
        where (c.care_cycle_id is null or c.queue_state = 'QUEUED')
          and (cv.needs_human_attention = true or c.queue_state = 'QUEUED')`,
    );
    assert.equal(leftoverClaimable.length, 0, "pool should be empty before pool concurrency race");

    const poolConv1 = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "FACEBOOK_PAGE", FB_EXT_ID, "psid_race_pool_01", "INBOUND_CUSTOMER", "TEXT", "fb_race_pool_1",
        "Gọi cho em tư vấn gấp với ạ", "{}", "Ứng Viên Race Pool 1", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    knownPiiTokens.add("Ứng Viên Race Pool 1");
    assert.equal(poolConv1.needs_human_attention, true);

    const poolSettled = await Promise.allSettled(
      raceManagers.map((actor, idx) =>
        rpcOn(
          raceClients[idx],
          "crm_assign_or_claim_conversation_v1",
          [actor.auth, actor.app, "CLAIM", null, null, null, nextIdem(`race_pool_${idx}`)],
          CASTS.assignOrClaimConv,
        ),
      ),
    );
    const poolRejected = poolSettled.filter((r) => r.status === "rejected");
    assert.equal(poolRejected.length, 0, `pool SKIP LOCKED claim must have 0 errors, got: ${poolRejected.map((r) => `${r.reason?.code}:${r.reason?.message}`).join(", ")}`);
    const poolWinners = poolSettled.filter((r) => r.status === "fulfilled" && r.value?.claimed === true);
    const poolEmpty = poolSettled.filter((r) => r.status === "fulfilled" && r.value?.claimed === false);
    assert.equal(poolWinners.length, 1, "exact 1 winner on 1-item pool claim");
    assert.equal(poolEmpty.length, 3, "exact 3 non-error claimed=false losers");
    assert.equal(poolWinners[0].value.conversation_id, poolConv1.conversation_id);
  });

  it("7. Strict 0-PII for CRM_BOD_VIEWER: PT403 on ALL inbox RPCs + accurate omnichannel counters in analytics", async () => {
    const { rows: [anyConv] } = await db.query("select conversation_id::text from public.crm_conversations limit 1");
    assert.ok(anyConv?.conversation_id);

    // CRM_BOD_VIEWER gets PT403 on ALL 8 user-facing Phase 3 inbox/channel/quick-reply RPCs
    await expectRpcError(db, "crm_list_channel_accounts_v1", [actors.bod.auth, actors.bod.app, false], CASTS.listChannels, "PT403");
    await expectRpcError(
      db,
      "crm_upsert_channel_account_v1",
      [actors.bod.auth, actors.bod.app, null, null, "ZALO_OA", "oa_bod", "BOD", "app", null, null, null, null, null, null, null, true, nextIdem("bod_ch")],
      CASTS.upsertChannel,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_list_conversations_v1",
      [actors.bod.auth, actors.bod.app, null, null, null, false, null, 1, 20],
      CASTS.listConversations,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_get_conversation_thread_v1",
      [actors.bod.auth, actors.bod.app, anyConv.conversation_id, null, null, 60],
      CASTS.getThread,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.bod.auth, actors.bod.app, "CLAIM", anyConv.conversation_id, null, null, nextIdem("bod_clm")],
      CASTS.assignOrClaimConv,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_record_outbound_message_v1",
      [actors.bod.auth, actors.bod.app, anyConv.conversation_id, null, null, null, "OUTBOUND_AGENT", "TEXT", "Hi", null, "{}", "SENT", null, nextIdem("bod_out")],
      CASTS.recordOutbound,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_attach_phone_to_social_contact_v1",
      [actors.bod.auth, actors.bod.app, anyConv.conversation_id, "0988000111", false, nextIdem("bod_att")],
      CASTS.attachPhone,
      "PT403",
    );
    await expectRpcError(db, "crm_list_quick_replies_v1", [actors.bod.auth, actors.bod.app, null], CASTS.listQuickReplies, "PT403");

    // BOD Analytics succeeds and returns exact omnichannel counters matching live DB ground truth
    const summary = await rpcOn(
      db,
      "crm_get_analytics_summary_v1",
      [actors.bod.auth, actors.bod.app, null, null, null, null, null],
      CASTS.analytics,
    );
    assert.ok(summary.omnichannel && typeof summary.omnichannel === "object");

    const { rows: [truth] } = await db.query(
      `select count(*)::integer as total_conversations,
              count(*) filter (where ca.channel_kind = 'ZALO_OA')::integer as zalo_conversations,
              count(*) filter (where ca.channel_kind = 'FACEBOOK_PAGE')::integer as facebook_conversations,
              count(*) filter (where cv.has_phone = true)::integer as phone_captured_count,
              count(*) filter (
                where cv.waiting_agent_reply_since is not null
                  and cv.waiting_agent_reply_since <= now() - interval '10 minutes'
                  and coalesce(c.queue_state, 'OPEN') <> 'CLOSED'
              )::integer as sla_breached_open_count,
              round(avg(greatest(0, extract(epoch from (cv.first_agent_reply_at - cv.created_at)))) filter (where cv.first_agent_reply_at is not null))::integer as avg_first_response_seconds
         from public.crm_conversations cv
         join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
         left join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id`,
    );

    assert.equal(summary.omnichannel.total_conversations, truth.total_conversations);
    assert.equal(summary.omnichannel.zalo_conversations, truth.zalo_conversations);
    assert.equal(summary.omnichannel.facebook_conversations, truth.facebook_conversations);
    assert.equal(summary.omnichannel.phone_captured_count, truth.phone_captured_count);
    assert.equal(summary.omnichannel.sla_breached_open_count, truth.sla_breached_open_count);
    assert.equal(summary.omnichannel.avg_first_response_seconds, truth.avg_first_response_seconds);
    assert.ok(summary.omnichannel.total_conversations >= 8);
    assert.ok(summary.omnichannel.zalo_conversations >= 4);
    assert.ok(summary.omnichannel.facebook_conversations >= 4);
    assert.ok(summary.omnichannel.phone_captured_count >= 4);
    assert.ok(summary.omnichannel.sla_breached_open_count >= 1);
    assert.equal(typeof summary.omnichannel.avg_first_response_seconds, "number");

    // Source channel filter on omnichannel analytics
    const zaloOnly = await rpcOn(
      db,
      "crm_get_analytics_summary_v1",
      [actors.bod.auth, actors.bod.app, null, null, "ZALO_OA", null, null],
      CASTS.analytics,
    );
    assert.equal(zaloOnly.omnichannel.total_conversations, truth.zalo_conversations);
    assert.equal(zaloOnly.omnichannel.facebook_conversations, 0);

    // Strict 0-PII assertion on BOD analytics JSON
    const serialized = JSON.stringify(summary);
    const noUuids = serialized.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>");
    assert.equal(/(^|[^0-9])0[0-9]{9,10}([^0-9]|$)/.test(noUuids), false, "analytics must contain zero phone numbers");
    assert.equal(/[0-9]{12}/.test(noUuids), false, "analytics must contain zero 12-digit CCCDs");
    for (const secretOrPii of [
      ...knownPiiTokens,
      CIPHER_ACCESS_1,
      CIPHER_ACCESS_2,
      CIPHER_REFRESH_1,
      CIPHER_REFRESH_2,
      CIPHER_FB_ACCESS,
      "Em muốn ứng tuyển",
      "Chào chị, em hỗ trợ phỏng vấn ngay nhé!",
    ]) {
      assert.equal(serialized.includes(secretOrPii), false, `analytics leaked PII or secret: ${secretOrPii}`);
    }
  });

  it("8. Reviewer #922/#925 regressions: channel IV retry replay, webhook merge tag/transfer + Manager same-owner attach, stale care_cycle_id healing, and CLOSED SLA exclusion", async () => {
    // #1: crm_upsert_channel_account_v1 retries with fresh AES-GCM IV ciphertext under same idempotency_key -> replayed: true
    const retryIdem = nextIdem("ch_iv_retry");
    const ivA = await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "ZALO_OA", "oa_hrp_iv_retry_004", "Zalo OA IV Retry", "zalo_app_iv", null,
        "v1:aXZfYV9yYW5kb21fY2lwaGVydGV4dA==:tagA", "v1:cmVmX2FfY2lwaGVydGV4dA==:tagA",
        null, null, null, null, true, retryIdem,
      ],
      CASTS.upsertChannel,
    );
    assert.equal(ivA.replayed, false);

    const ivB = await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "ZALO_OA", "oa_hrp_iv_retry_004", "Zalo OA IV Retry", "zalo_app_iv", null,
        "v1:aXZfYl9kaWZmZXJlbnRfY2lwaGVydGV4dA==:tagB", "v1:cmVmX2JfY2lwaGVydGV4dA==:tagB",
        null, null, null, null, true, retryIdem,
      ],
      CASTS.upsertChannel,
    );
    assert.equal(ivB.replayed, true, "retrying channel upsert with fresh AES-GCM IV must replay cleanly");
    assert.equal(ivB.channel_account.channel_account_id, ivA.channel_account.channel_account_id);

    // #2a: ASSIGNED 0-phone social chat + tag auto-extracts phone of existing QUEUED contact -> transfers QUEUED target to active agent & preserves tag
    const tagsRes = await rpcOn(db, "crm_list_tags_v1", [actors.manager.auth, actors.manager.app, false], CASTS.listTags);
    const seedTagId = tagsRes.items[0].tag_id;

    const queuedTargetPhone = "0934111222";
    const queuedTargetLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.manager.auth, actors.manager.app, "Phạm Thị Queued Target", queuedTargetPhone, "MANUAL", null,
        "PROJ_P3_FOX", parkId, provinceId, "Queued target", null, null, null, false, false, nextIdem("reg2a_q"),
      ],
      CASTS.createManual,
    );
    assert.equal(queuedTargetLead.queue_state, "QUEUED");

    const socialQ = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_reg2a_01", "INBOUND_CUSTOMER", "TEXT", "z_r2a_1",
        "Em cần nhân viên tư vấn ạ", "{}", "Phạm Thị Zalo 2A", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    const asgQ = await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", socialQ.conversation_id, actors.agent3.app, null, nextIdem("reg2a_asg")],
      CASTS.assignOrClaimConv,
    );
    await rpcOn(
      db,
      "crm_set_care_cycle_tags_v1",
      [actors.agent3.auth, actors.agent3.app, [asgQ.care_cycle_id], [seedTagId], "SET", nextIdem("reg2a_tag")],
      CASTS.setCycleTags,
    );

    const merge2a = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_reg2a_01", "INBOUND_CUSTOMER", "TEXT", "z_r2a_2",
        `Số em là ${queuedTargetPhone} nhé`, "{}", "Phạm Thị Zalo 2A", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(merge2a.merged_contact, true);
    assert.equal(merge2a.care_cycle_id, queuedTargetLead.care_cycle_id);
    const thread2a = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent3.auth, actors.agent3.app, socialQ.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.equal(thread2a.phone_masked, false, "active Agent 3 must stay assigned & unmasked after QUEUED phone merge");
    assert.equal(thread2a.cycle.queue_state, "ASSIGNED");
    assert.equal(thread2a.cycle.assigned_app_user_id, actors.agent3.app);
    assert.ok(thread2a.cycle.tags.some((t) => t.tag_id === seedTagId), "tags from closed stub cycle must copy onto target cycle");

    // #2b: ASSIGNED 0-phone social chat auto-extracts phone of protection-EXPIRED Agent 1 contact -> transfers to Agent 3
    const expiredWebhookPhone = "0934333444";
    const expTargetLead = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Ngô Văn Expired Webhook", expiredWebhookPhone, "MANUAL", null,
        "PROJ_P3_FOX", parkId, provinceId, "Expired webhook target", null, null, null, true, false, nextIdem("reg2b_e"),
      ],
      CASTS.createManual,
    );
    await db.query(
      "update public.crm_care_cycles set assigned_at = now() - interval '30 days', last_meaningful_touch_at = now() - interval '30 days' where care_cycle_id = $1::uuid",
      [expTargetLead.care_cycle_id],
    );
    const socialExp = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_reg2b_01", "INBOUND_CUSTOMER", "TEXT", "z_r2b_1",
        "Cho em hỏi công việc", "{}", "Ngô Văn Zalo 2B", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", socialExp.conversation_id, actors.agent3.app, null, nextIdem("reg2b_asg")],
      CASTS.assignOrClaimConv,
    );
    // SEC-12: Unverified free-text phone matching an ASSIGNED contact stays isolated
    const merge2bUnverified = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_reg2b_01", "INBOUND_CUSTOMER", "TEXT", "z_r2b_2_ft",
        `Alo gọi ${expiredWebhookPhone}`, "{}", "Ngô Văn Zalo 2B", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(merge2bUnverified.merged_contact, false);
    // Verified explicit phone widget transfers expired-protection cycle to active social Agent 3
    const merge2b = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_reg2b_01", "INBOUND_CUSTOMER", "TEXT", "z_r2b_2",
        "Xác nhận chia sẻ SĐT", "{}", "Ngô Văn Zalo 2B", null, expiredWebhookPhone, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    assert.equal(merge2b.merged_contact, true);
    const thread2b = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent3.auth, actors.agent3.app, socialExp.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.equal(thread2b.cycle.assigned_app_user_id, actors.agent3.app, "expired owner must transfer to active social Agent 3");
    assert.equal(thread2b.phone_masked, false);

    // #2c: Manager attaching phone already owned by Agent 1 onto Agent 1's own social chat -> reassigned_to_protected_owner = false
    const sameOwnerPhone = "0934555666";
    await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [
        actors.agent1.auth, actors.agent1.app, "Trịnh Thị SameOwner", sameOwnerPhone, "MANUAL", null,
        "PROJ_P3_FOX", parkId, provinceId, "Same owner", null, null, null, true, false, nextIdem("reg2c_a1"),
      ],
      CASTS.createManual,
    );
    const sameOwnerSocial = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_reg2c_01", "INBOUND_CUSTOMER", "TEXT", "z_r2c_1",
        "Em cần hỗ trợ", "{}", "Trịnh Thị Zalo 2C", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", sameOwnerSocial.conversation_id, actors.agent1.app, null, nextIdem("reg2c_asg")],
      CASTS.assignOrClaimConv,
    );
    const mgrSameOwnerAtt = await rpcOn(
      db,
      "crm_attach_phone_to_social_contact_v1",
      [actors.manager.auth, actors.manager.app, sameOwnerSocial.conversation_id, sameOwnerPhone, false, nextIdem("reg2c_att")],
      CASTS.attachPhone,
    );
    assert.equal(mgrSameOwnerAtt.merged_contact, true);
    assert.equal(mgrSameOwnerAtt.assigned_app_user_id, actors.agent1.app);
    assert.equal(mgrSameOwnerAtt.reassigned_to_protected_owner, false, "Manager attaching for same owner must not flag reassigned_to_protected_owner");

    // #3 & #4: Stale CLOSED care_cycle_id -> CLOSED excluded from sla_breached; once new ASSIGNED cycle opens, list/thread/outbound prefer live open cycle & self-heal
    const stalePhone = "0934777888";
    const staleConv = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_reg34_01", "INBOUND_CUSTOMER", "TEXT", "z_r34_1",
        `Số em ${stalePhone}`, "{}", "Lý Văn StaleCycle", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );
    const oldCycleId = staleConv.care_cycle_id;
    // Close oldCycleId and backdate waiting_agent_reply_since > 10m -> #4 CLOSED cycle must NOT be sla_breached!
    await db.query(
      "update public.crm_care_cycles set queue_state = 'CLOSED', stage = 'CLOSED_NO_CONVERT', closed_at = now() where care_cycle_id = $1::uuid",
      [oldCycleId],
    );
    await db.query(
      "update public.crm_conversations set waiting_agent_reply_since = now() - interval '25 minutes' where conversation_id = $1::uuid",
      [staleConv.conversation_id],
    );

    const closedThread = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.manager.auth, actors.manager.app, staleConv.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.equal(closedThread.sla_breached, false, "CLOSED cycle must have sla_breached = false in thread");

    const closedSlaList = await rpcOn(
      db,
      "crm_list_conversations_v1",
      [actors.manager.auth, actors.manager.app, "ALL", null, null, true, null, 1, 50],
      CASTS.listConversations,
    );
    assert.equal(
      closedSlaList.items.some((i) => i.conversation_id === staleConv.conversation_id),
      false,
      "CLOSED cycle must be excluded from only_sla_breached=true list",
    );

    // Now open a NEW ASSIGNED cycle for Agent 2 on the same contact while crm_conversations.care_cycle_id still points to stale oldCycleId!
    const { rows: [newCycleRow] } = await db.query(
      `insert into public.crm_care_cycles (
         contact_id, queue_state, stage, assigned_app_user_id, assigned_person_id, assigned_at,
         latest_source_channel, latest_source_at
       ) values ($1::uuid, 'ASSIGNED', 'CONTACTING', $2::uuid, $3::uuid, now(), 'MANUAL', now())
       returning care_cycle_id::text`,
      [staleConv.contact_id, actors.agent2.app, actors.agent2.personId],
    );
    const newCycleId = newCycleRow.care_cycle_id;

    // Agent 2 sees it in MY_ASSIGNED unmasked with newCycleId; Agent 1 gets PT403 on thread
    const a2List = await rpcOn(
      db,
      "crm_list_conversations_v1",
      [actors.agent2.auth, actors.agent2.app, "MY_ASSIGNED", null, null, false, null, 1, 50],
      CASTS.listConversations,
    );
    const a2Item = a2List.items.find((i) => i.conversation_id === staleConv.conversation_id);
    assert.ok(a2Item, "live open cycle must surface conversation in Agent 2 MY_ASSIGNED despite stale cv.care_cycle_id");
    assert.equal(a2Item.care_cycle_id, newCycleId);
    assert.equal(a2Item.phone_masked, false);
    assert.equal(a2Item.primary_phone, stalePhone);

    const a2Thread = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent2.auth, actors.agent2.app, staleConv.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.equal(a2Thread.phone_masked, false);
    assert.equal(a2Thread.cycle.care_cycle_id, newCycleId);
    assert.equal(a2Thread.sla_breached, true, "reopened ASSIGNED cycle restores SLA > 10m alert");

    await expectRpcError(
      db,
      "crm_get_conversation_thread_v1",
      [actors.agent1.auth, actors.agent1.app, staleConv.conversation_id, null, null, 60],
      CASTS.getThread,
      "PT403",
    );

    // Outbound message by Agent 2 succeeds and self-heals crm_conversations.care_cycle_id -> newCycleId
    const healedOut = await rpcOn(
      db,
      "crm_record_outbound_message_v1",
      [
        actors.agent2.auth, actors.agent2.app, staleConv.conversation_id, null, null, zaloChannelId,
        "OUTBOUND_AGENT", "TEXT", "Chào anh, em tiếp nhận lại hồ sơ nhé!", "z_healed_out_1",
        "{}", "SENT", null, nextIdem("reg3_heal"),
      ],
      CASTS.recordOutbound,
    );
    assert.equal(healedOut.care_cycle_id, newCycleId);
    const { rows: [healedConv] } = await db.query(
      "select care_cycle_id::text from public.crm_conversations where conversation_id = $1::uuid",
      [staleConv.conversation_id],
    );
    assert.equal(healedConv.care_cycle_id, newCycleId, "outbound reply self-healed stale crm_conversations.care_cycle_id");
  });

  it("9. Canonical staff full-name resolution across catalogs, Inbox & CRM RPCs + strict internal helper ACL", async () => {
    // 9a. Strict ACL on internal helper crm__internal_resolve_user_display_name(uuid): 0 grants for PUBLIC/anon/authenticated/service_role
    const { rows: [aclRow] } = await db.query(
      `select p.oid::regprocedure::text as sig,
              p.prosecdef,
              p.proconfig,
              pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname = 'crm__internal_resolve_user_display_name'`,
    );
    assert.ok(aclRow, "crm__internal_resolve_user_display_name must exist");
    assert.equal(aclRow.prosecdef, true);
    assert.ok((aclRow.proconfig ?? []).includes("search_path=pg_catalog, public"));
    assert.equal(aclRow.pub_exec, false, "PUBLIC must not execute crm__internal_resolve_user_display_name");
    assert.equal(aclRow.anon_exec, false, "anon must not execute crm__internal_resolve_user_display_name");
    assert.equal(aclRow.auth_exec, false, "authenticated must not execute crm__internal_resolve_user_display_name");
    assert.equal(aclRow.svc_exec, false, "service_role must not execute crm__internal_resolve_user_display_name");

    for (const role of ["anon", "authenticated", "service_role"]) {
      await db.query("begin");
      try {
        await db.query(`set local role ${role}`);
        await assert.rejects(
          () => db.query("select public.crm__internal_resolve_user_display_name($1::uuid)", [actors.agent1.app]),
          (err) => err?.code === "42501",
          `${role} must fail with 42501 when calling crm__internal_resolve_user_display_name`,
        );
      } finally {
        await db.query("rollback").catch(() => {});
      }
    }

    async function seedLoginUser(loginLocal, storedDisplayName) {
      const auth = nextUuid();
      const app = nextUuid();
      const email = `${loginLocal}@hrpartner.vn`;
      await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
      await db.query(
        `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
         values ($1::uuid, $2::uuid, $3, true, true, 1)`,
        [app, auth, storedDisplayName],
      );
      const aIdem = nextUuid();
      await rpcOn(
        db,
        "direct_entry_authz_assign_group_member_admin",
        [OWNER.auth, OWNER.app, app, agentGroupId, 1, "Assign CRM_AGENT for full-name resolution test", aIdem, sha256(`fnm:${app}:${aIdem}`)],
        CASTS.assignGroup,
      );
      return { auth, app, email };
    }

    // Priority 1: u.display_name = "anhnh.td", organization_persons.full_name = "Nguyễn Hoàng Anh"
    const userAnh = await seedLoginUser("anhnh.td", "anhnh.td");
    const anhPersonId = nextUuid();
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
       values ($1::uuid, 'HRP9801', 'Nguyễn Hoàng Anh', 'ACTIVE', 1)`,
      [anhPersonId],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Link anhnh.td to person')`,
      [userAnh.app, anhPersonId],
    );

    // Priority 2: u.display_name = "haynt.td" AND organization_persons.full_name = "haynt.td" (login-like backfill),
    // while verified direct_entry_app_user_recruiter_links -> recruiters.display_name = "Nguyễn Thị Hây"
    const userHay = await seedLoginUser("haynt.td", "haynt.td");
    const hayPersonId = nextUuid();
    const hayRecId = nextUuid();
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
       values ($1::uuid, 'HRP9802', 'haynt.td', 'ACTIVE', 1)`,
      [hayPersonId],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Link haynt.td with login-like person name')`,
      [userHay.app, hayPersonId],
    );
    await db.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, active)
       values ($1::uuid, 'Nguyễn Thị Hây', 'haynt.td', true)`,
      [hayRecId],
    );
    await db.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current)
       values ($1::uuid, $2::uuid, true, '2025-01-01', true)`,
      [userHay.app, hayRecId],
    );

    // Priority 3: u.display_name = "maynt.td", unlinked to person/recruiter, unambiguous recruiters.personnel_code = "maynt.td"
    const userMay = await seedLoginUser("maynt.td", "maynt.td");
    const mayRecId = nextUuid();
    await db.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, active)
       values ($1::uuid, 'Nguyễn Thị Mây', 'maynt.td', true)`,
      [mayRecId],
    );

    // Fallback: u.display_name = "unlinked.td", no organization_persons & no recruiters match
    const userFallback = await seedLoginUser("unlinked.td", "unlinked.td");

    // 9b. crm_get_reference_catalogs_v1 resolves full names for all 3 priorities and safely falls back
    const catalogs = await rpcOn(
      db,
      "crm_get_reference_catalogs_v1",
      [actors.manager.auth, actors.manager.app],
      CASTS.refCatalogs,
    );
    const byId = new Map((catalogs.crm_assignees ?? []).map((u) => [u.app_user_id, u.display_name]));
    assert.equal(byId.get(userAnh.app), "Nguyễn Hoàng Anh", "Priority 1: organization_persons.full_name must override anhnh.td");
    assert.equal(byId.get(userHay.app), "Nguyễn Thị Hây", "Priority 2: verified recruiter link must override login-like haynt.td");
    assert.equal(byId.get(userMay.app), "Nguyễn Thị Mây", "Priority 3: unambiguous personnel_code match must resolve maynt.td");
    assert.equal(byId.get(userFallback.app), "unlinked.td", "Fallback: direct_entry_app_users.display_name preserved when no full name exists");

    // 9c. Inbox RPCs (assign, list conversations, thread, outbound message + historical message read-time fix) & CRM list/detail/weights
    const convIn = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", ZALO_EXT_ID, "zuser_fullname_01", "INBOUND_CUSTOMER", "TEXT", "z_fn_in_1",
        "Em muốn hỏi việc làm ạ", "{}", "Trần Văn Ứng Viên", null, null, null, null, null,
      ],
      CASTS.ingestWebhook,
    );

    const assignRes = await rpcOn(
      db,
      "crm_assign_or_claim_conversation_v1",
      [actors.manager.auth, actors.manager.app, "ASSIGN", convIn.conversation_id, userAnh.app, "Test full name", nextIdem("fn_assign")],
      CASTS.assignOrClaimConv,
    );
    assert.equal(assignRes.assigned_display_name, "Nguyễn Hoàng Anh", "crm_assign_or_claim_conversation_v1 must return resolved full name");

    const convList = await rpcOn(
      db,
      "crm_list_conversations_v1",
      [actors.manager.auth, actors.manager.app, "ALL", null, userAnh.app, false, null, 1, 50],
      CASTS.listConversations,
    );
    const convRow = convList.items.find((i) => i.conversation_id === convIn.conversation_id);
    assert.ok(convRow, "assigned conversation must appear under assignee filter");
    assert.equal(convRow.assigned_display_name, "Nguyễn Hoàng Anh", "crm_list_conversations_v1 must return resolved full name");

    // Record new outbound message as userAnh (should snapshot resolved full name) + seed legacy message storing "anhnh.td"
    await rpcOn(
      db,
      "crm_record_outbound_message_v1",
      [
        userAnh.auth, userAnh.app, convIn.conversation_id, null, null, zaloChannelId,
        "OUTBOUND_AGENT", "TEXT", "Chào em, anh Hoàng Anh hỗ trợ em nhé!", "z_fn_out_1",
        "{}", "SENT", null, nextIdem("fn_out"),
      ],
      CASTS.recordOutbound,
    );
    await db.query(
      `insert into public.crm_conversation_messages (
         conversation_id, provider_msg_id, sender_kind, sender_app_user_id, sender_display_name,
         content_type, body_text, attachment_meta, delivery_status
       ) values ($1::uuid, 'z_fn_legacy_1', 'OUTBOUND_AGENT', $2::uuid, 'anhnh.td', 'TEXT', 'Tin nhắn cũ trước hotfix', '{}'::jsonb, 'DELIVERED')`,
      [convIn.conversation_id, userAnh.app],
    );

    const thread = await rpcOn(
      db,
      "crm_get_conversation_thread_v1",
      [actors.manager.auth, actors.manager.app, convIn.conversation_id, null, null, 60],
      CASTS.getThread,
    );
    assert.equal(thread.cycle.assigned_display_name, "Nguyễn Hoàng Anh", "crm_get_conversation_thread_v1 cycle must return resolved full name");
    const agentMsgs = thread.messages.filter((m) => m.sender_kind === "OUTBOUND_AGENT");
    assert.equal(agentMsgs.length, 2);
    for (const msg of agentMsgs) {
      assert.equal(msg.sender_display_name, "Nguyễn Hoàng Anh", "both new and legacy OUTBOUND_AGENT messages must resolve full name");
    }

    // Verify care cycles list v4, detail v1, and dispatch weights v1 also resolve full name
    const cycleDetail = await rpcOn(
      db,
      "crm_get_care_cycle_detail_v1",
      [actors.manager.auth, actors.manager.app, assignRes.care_cycle_id],
      CASTS.cycleDetail,
    );
    assert.equal(cycleDetail.cycle.assigned_display_name, "Nguyễn Hoàng Anh");

    const cyclesList = await rpcOn(
      db,
      "crm_list_care_cycles_v4",
      [
        actors.manager.auth, actors.manager.app, "ASSIGNED", null, null, userAnh.app,
        null, null, null, null, false, false, false, 1, 20, null, null, "ALL",
        null, null, null, false, false, null,
      ],
      CASTS.listCyclesV4,
    );
    const listedCycle = cyclesList.items.find((c) => c.care_cycle_id === assignRes.care_cycle_id);
    assert.ok(listedCycle);
    assert.equal(listedCycle.assigned_display_name, "Nguyễn Hoàng Anh");

    const weights = await rpcOn(
      db,
      "crm_list_dispatch_weights_v1",
      [actors.manager.auth, actors.manager.app],
      CASTS.dispatchWeights,
    );
    const weightById = new Map((weights.items ?? []).map((w) => [w.app_user_id, w.display_name]));
    assert.equal(weightById.get(userAnh.app), "Nguyễn Hoàng Anh");
    assert.equal(weightById.get(userHay.app), "Nguyễn Thị Hây");
    assert.equal(weightById.get(userMay.app), "Nguyễn Thị Mây");
    assert.equal(weightById.get(userFallback.app), "unlinked.td");

    // 9d. Hardened resolver edge cases (20261211030000):
    //   - Ended organization_account_person_links fallback
    //   - recruiter_aliases.reporting_key (active beats inactive, ambiguous active stays fail-closed)
    //   - organization_persons.contact_email match
    //   - auth.users.raw_user_meta_data.full_name fallback
    //   - unverified recruiter link fallback + recruiter -> organization_persons.recruiter_id full_name
    const userEndedLink = await seedLoginUser("endedlink.td", "endedlink.td");
    const endedPersonId = nextUuid();
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
       values ($1::uuid, 'HRP9811', 'Trần Quốc Bảo', 'ACTIVE', 1)`,
      [endedPersonId],
    );
    await db.query(
      `insert into public.organization_account_person_links (
         app_user_id, person_id, started_at, ended_at, source_kind, reason, ended_reason
       ) values (
         $1::uuid, $2::uuid, '2025-01-01T00:00:00Z', '2026-01-01T00:00:00Z',
         'ADMIN_MUTATION', 'Initial link', 'Historical rotation'
       )`,
      [userEndedLink.app, endedPersonId],
    );

    const userAliasActiveWins = await seedLoginUser("aliaswin.td", "aliaswin.td");
    const aliasRecActiveId = nextUuid();
    const aliasRecInactiveId = nextUuid();
    await db.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, active)
       values ($1::uuid, 'Lê Minh Khôi', 'LEGACY_KHOI_ACT', true),
              ($2::uuid, 'Lê Minh Cũ', 'LEGACY_KHOI_OLD', false)`,
      [aliasRecActiveId, aliasRecInactiveId],
    );
    await db.query(
      `insert into public.recruiter_aliases (recruiter_id, reporting_key, valid_from)
       values ($1::uuid, 'aliaswin.td', '2025-06-01'),
              ($2::uuid, 'aliaswin.td', '2024-01-01')`,
      [aliasRecActiveId, aliasRecInactiveId],
    );

    const userAliasAmbiguous = await seedLoginUser("aliasambig.td", "aliasambig.td");
    const ambigRec1 = nextUuid();
    const ambigRec2 = nextUuid();
    await db.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, active)
       values ($1::uuid, 'Phạm Văn Một', 'AMBIG_1', true),
              ($2::uuid, 'Phạm Văn Hai', 'AMBIG_2', true)`,
      [ambigRec1, ambigRec2],
    );
    await db.query(
      `insert into public.recruiter_aliases (recruiter_id, reporting_key, valid_from)
       values ($1::uuid, 'aliasambig.td', '2025-01-01'),
              ($2::uuid, 'aliasambig.td', '2025-02-01')`,
      [ambigRec1, ambigRec2],
    );

    const userEmailMatch = await seedLoginUser("emailmatch.td", "emailmatch.td");
    const emailPersonId = nextUuid();
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, contact_email, status, version)
       values ($1::uuid, 'HRP9812', 'Vũ Thị Mai Hương', $2, 'ACTIVE', 1)`,
      [emailPersonId, userEmailMatch.email],
    );

    const userMetaAuth = nextUuid();
    const userMetaApp = nextUuid();
    await db.query(
      `insert into auth.users (id, email, raw_user_meta_data)
       values ($1::uuid, 'metaonly.td@hrpartner.vn', '{"full_name": "Đặng Thị Ngọc Ánh"}'::jsonb)`,
      [userMetaAuth],
    );
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, 'metaonly.td', true, true, 1)`,
      [userMetaApp, userMetaAuth],
    );
    {
      const metaIdem = nextUuid();
      await rpcOn(
        db,
        "direct_entry_authz_assign_group_member_admin",
        [OWNER.auth, OWNER.app, userMetaApp, agentGroupId, 1, "Assign CRM_AGENT for auth metadata full-name test", metaIdem, sha256(`fnm:${userMetaApp}:${metaIdem}`)],
        CASTS.assignGroup,
      );
    }

    // Verified recruiter link whose recruiters.display_name is login-like,
    // while organization_persons.recruiter_id carries the canonical full_name.
    const userRecPerson = await seedLoginUser("recperson.td", "recperson.td");
    const recPersonRecId = nextUuid();
    const recPersonOrgId = nextUuid();
    await db.query(
      `insert into public.recruiters (recruiter_id, display_name, personnel_code, active)
       values ($1::uuid, 'recperson.td', 'RECP_HUY', true)`,
      [recPersonRecId],
    );
    await db.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from)
       values ($1::uuid, 'hrp', '2025-01-01')`,
      [recPersonRecId],
    );
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, status, recruiter_id, version)
       values ($1::uuid, 'HRP9813', 'Hoàng Gia Huy', 'ACTIVE', $2::uuid, 1)`,
      [recPersonOrgId, recPersonRecId],
    );
    await db.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current)
       values ($1::uuid, $2::uuid, true, '2025-01-01', true)`,
      [userRecPerson.app, recPersonRecId],
    );

    const hardenedCatalogs = await rpcOn(
      db,
      "crm_get_reference_catalogs_v1",
      [actors.manager.auth, actors.manager.app],
      CASTS.refCatalogs,
    );
    const hardenedById = new Map((hardenedCatalogs.crm_assignees ?? []).map((u) => [u.app_user_id, u.display_name]));
    assert.equal(hardenedById.get(userEndedLink.app), "Trần Quốc Bảo", "Ended organization_account_person_links must resolve person full_name");
    assert.equal(hardenedById.get(userAliasActiveWins.app), "Lê Minh Khôi", "Active recruiter alias match must beat inactive historical alias");
    assert.equal(hardenedById.get(userAliasAmbiguous.app), "aliasambig.td", "Ambiguous active aliases must fail closed to fallback");
    assert.equal(hardenedById.get(userEmailMatch.app), "Vũ Thị Mai Hương", "organization_persons.contact_email match must resolve full_name");
    assert.equal(hardenedById.get(userMetaApp), "Đặng Thị Ngọc Ánh", "auth.users.raw_user_meta_data.full_name must resolve when no DB profile name exists");
    assert.equal(hardenedById.get(userRecPerson.app), "Hoàng Gia Huy", "Verified recruiter link must resolve organization_persons.full_name via recruiter_id when recruiters.display_name is login-like");
  });
});
