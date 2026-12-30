/**
 * Migration #401: CRM Branch Leader Hard Branch Scoping & Telesale Control
 * Real PostgreSQL 18 Integration Suite.
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Admin RPCs (`crm_list_branch_leader_scopes_v1`, `crm_set_branch_leader_scopes_v1`):
 *      - Strictly ADMIN-only (`PT403` for non-admin / branch leader).
 *      - Rejects global admin target (`PT400`).
 *      - Supports single-branch (`leaderBN` -> `[BN]`) and multi-branch (`leaderMulti` -> `[BN, VP]`).
 *   2. `crm_resolve_actor_access`:
 *      - `leaderBN`: `can_manage_crm = true`, `is_branch_scoped_manager = true`, `managed_branch_ids = [BN]`.
 *      - `leaderMulti`: `[BN, VP]`.
 *      - `OWNER` (Full Admin): stays global (`is_branch_scoped_manager = false`).
 *   3. Hard isolation across Leads, Detail, Assign, Recall, Stop-Care:
 *      - `leaderBN` sees ONLY `BN` leads (0 `VP`, 0 `NULL`), `pool_counts` scoped to `BN`.
 *      - `leaderBN` blocked (`PT403`) from `VP` detail, `p_source_branch_id = VP`, assigning `VP` lead,
 *        assigning to `teleVP`, recalling `teleVP`, or stop-caring `VP` lead.
 *      - `leaderBN` CAN assign `BN` lead to `teleBN` and recall `teleBN`'s `BN` leads.
 *      - `leaderMulti` sees & operates BOTH `BN` and `VP` leads, blocked from `NULL`-branch leads.
 *   4. Hard isolation across Omnichannel Inbox (`crm_list_conversations_v1`,
 *      `crm_get_conversation_thread_v1`, `crm_assign_or_claim_conversation_v1`).
 *   5. Hard isolation across Analytics (`crm_get_analytics_summary_v1`).
 *   6. Branch Telesale Dispatch Weights (`crm_list_dispatch_weights_v1`,
 *      `crm_upsert_dispatch_weight_v2`):
 *      - `leaderBN` sees ONLY `teleBN` (not `teleVP`), `can_edit_weights = true`,
 *        `can_manage_telesale = false`, with `branch_ids` / `branch_names`.
 *      - `leaderBN` CAN toggle `auto_dispatch_enabled` and edit `allocation_weight` on `teleBN`.
 *      - `leaderBN` blocked (`PT403`) from editing `teleVP`, toggling `is_telesale`, or mutating
 *        global tags/campaigns/policy.
 *   7. Scope removal (`[]`) immediately revokes `is_branch_scoped_manager` & `can_manage_crm`.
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
  auth: "e4010000-0000-4000-8000-000000000001",
  app: "e4010000-0000-4000-8000-000000000002",
  email: "owner.bl401@hrpartner.vn",
  name: "BL401 Owner",
};

let seq = 1;
const nextUuid = () => `e4011000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "bl401") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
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

async function connect(port, database = "postgres", appName = "crm_bl401_test") {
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

async function expectRpcError(client, fn, args, casts, expectedCode, msgRegex = null) {
  let caught = null;
  try {
    await rpcOn(client, fn, args, casts);
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, `expected ${fn} to reject with ${expectedCode}`);
  assert.equal(caught.code, expectedCode, `expected code ${expectedCode}, got ${caught.code}: ${caught.message}`);
  if (msgRegex) {
    assert.match(caught.message, msgRegex);
  }
  return caught;
}

const CASTS = {
  actorPair: ["uuid", "uuid"],
  setBranchLeader: ["uuid", "uuid", "uuid", "uuid[]", "text"],
  upsertWeightV2: ["uuid", "uuid", "uuid", "numeric", "boolean", "integer", "text", "integer", "text", "boolean"],
  upsertChannelV2: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text",
    "text", "text", "text", "text", "timestamptz", "timestamptz", "text", "text", "boolean", "text",
    "uuid", "text", "uuid[]", "boolean", "text",
  ],
  ingestExternal: [
    "text", "text", "text", "text", "text", "text", "uuid", "uuid",
    "text", "text", "integer", "text", "text", "jsonb",
  ],
  ingestWebhook: [
    "text", "text", "text", "text",
    "text", "text", "text", "jsonb", "text", "text", "text", "text", "text", "timestamptz",
  ],
  listCyclesV5: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid", "uuid",
    "text", "boolean", "boolean", "boolean", "integer", "integer", "uuid[]",
    "text", "text", "text", "text", "integer", "boolean", "boolean", "text",
    "uuid", "uuid",
  ],
  cycleDetail: ["uuid", "uuid", "uuid"],
  assignClaimV3: [
    "uuid", "uuid", "text", "uuid[]", "uuid", "integer", "text", "text",
    "text", "text", "text", "text", "uuid", "integer", "boolean", "text",
  ],
  stopCare: ["uuid", "uuid", "text", "uuid[]", "text", "text", "text"],
  listConv: ["uuid", "uuid", "text", "text", "uuid", "boolean", "text", "integer", "integer"],
  convThread: ["uuid", "uuid", "uuid", "uuid", "uuid", "integer"],
  assignConv: ["uuid", "uuid", "text", "uuid", "uuid", "text", "text"],
  analyticsSummary: ["uuid", "uuid", "date", "date", "text", "uuid", "text"],
  upsertTag: ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "integer", "boolean", "text"],
  upsertCampaign: ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "uuid", "uuid", "boolean", "text"],
  updatePolicyV3: [
    "uuid", "uuid", "integer",
    "integer", "integer", "integer", "integer", "integer", "integer",
    "text[]", "boolean", "text", "text",
    "boolean", "integer", "boolean", "integer", "boolean",
    "boolean", "integer", "integer", "boolean",
  ],
};

describe("Migration #401: CRM Branch Leader Hard Branch Scoping & Telesale Control (Real PG18)", () => {
  let pgCtl;
  let tmpDir;
  let pgData;
  let pgLog;
  let port;
  let started = false;
  let db;

  let deptId;
  let branchBN;
  let branchVP;
  let pageBN;
  let pageVP;
  let leaderBN;
  let leaderMulti;
  let teleBN;
  let teleVP;
  let leadBN;
  let leadVP;
  let leadNull;
  let convBN;
  let convVP;

  async function seedUser(slug, displayName, { branchId = null } = {}) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const email = `${slug}@hrpartner.vn`;
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [app, auth, displayName],
    );
    const empCode = `BL-${String(seq++).padStart(4, "0")}`;
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
       values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
      [personId, empCode, displayName],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed BL401')`,
      [app, personId],
    );
    if (deptId) {
      await db.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'Seed BL401 dept')`,
        [personId, deptId],
      );
    }
    if (branchId) {
      const baIdem = nextUuid();
      await db.query(
        `insert into public.attendance_branch_assignments (
           app_user_id, branch_id, valid_from, assigned_by_user_id, idempotency_key, request_fingerprint
         )
         values ($1::uuid, $2::uuid, '2026-01-01', $3::uuid, $4::uuid, $5)`,
        [app, branchId, OWNER.app, baIdem, sha256(`aba:${app}:${branchId}:${baIdem}`)],
      );
    }
    return { auth, app, email, displayName, personId };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "crm-bl401-pg18-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"]);
    runBin(
      pgCtl,
      [
        "-D", pgData, "-l", pgLog,
        "-o", `-F -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c listen_addresses=127.0.0.1`,
        "start",
      ],
      { ignoreOutput: true },
    );
    started = true;

    db = await connect(port, "postgres", "crm_bl401_setup");
    await db.query("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
    await db.query(
      "create schema if not exists auth;" +
        " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmbl401pg18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });

    // Owner bootstrap
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [OWNER.app, OWNER.auth, OWNER.name],
    );
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed BL401 owner'
         from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
      [OWNER.app],
    );

    const { rows: [dept] } = await db.query(
      "select department_id::text from public.organization_departments where is_active = true order by created_at asc limit 1",
    );
    deptId = dept?.department_id ?? null;

    // Seed 2 branches (BN & VP)
    const { rows: [bn] } = await db.query(
      `insert into public.attendance_branches (branch_code, display_name, branch_kind, active, updated_by_user_id)
       values ('BL_BN', 'Chi nhánh Bắc Ninh', 'BRANCH', true, $1::uuid)
       returning branch_id::text`,
      [OWNER.app],
    );
    const { rows: [vp] } = await db.query(
      `insert into public.attendance_branches (branch_code, display_name, branch_kind, active, updated_by_user_id)
       values ('BL_VP', 'Chi nhánh Vĩnh Phúc', 'BRANCH', true, $1::uuid)
       returning branch_id::text`,
      [OWNER.app],
    );
    branchBN = bn.branch_id;
    branchVP = vp.branch_id;

    // Seed actors
    leaderBN = await seedUser("leader.bn", "Leader Bắc Ninh", { branchId: branchBN });
    leaderMulti = await seedUser("leader.multi", "Leader BN + VP", { branchId: branchBN });
    teleBN = await seedUser("tele.bn", "Telesale Bắc Ninh", { branchId: branchBN });
    teleVP = await seedUser("tele.vp", "Telesale Vĩnh Phúc", { branchId: branchVP });

    // Enable Telesale role (initially auto_dispatch_enabled = true, weight = 1)
    for (const tele of [teleBN, teleVP]) {
      await rpcOn(
        db,
        "crm_upsert_dispatch_weight_v2",
        [OWNER.auth, OWNER.app, tele.app, 1, true, null, "seed tele", null, nextIdem("wt"), true],
        CASTS.upsertWeightV2,
      );
    }

    // Seed 2 Facebook channel accounts (BN & VP) with BRANCH_QUEUE_ONLY so leads start QUEUED cleanly
    pageBN = await rpcOn(
      db,
      "crm_upsert_channel_account_v2",
      [
        OWNER.auth, OWNER.app, null, null, "FACEBOOK_PAGE", "fb_page_bn_401", "Page Bắc Ninh",
        null, null, null, null, null, null, null, null, true, nextIdem("chbn"),
        branchBN, "BRANCH_QUEUE_ONLY", [], false, null,
      ],
      CASTS.upsertChannelV2,
    );
    pageVP = await rpcOn(
      db,
      "crm_upsert_channel_account_v2",
      [
        OWNER.auth, OWNER.app, null, null, "FACEBOOK_PAGE", "fb_page_vp_401", "Page Vĩnh Phúc",
        null, null, null, null, null, null, null, null, true, nextIdem("chvp"),
        branchVP, "BRANCH_QUEUE_ONLY", [], false, null,
      ],
      CASTS.upsertChannelV2,
    );
    assert.ok(pageBN.channel_account?.channel_account_id ?? pageBN.channel_account_id);
    assert.ok(pageVP.channel_account?.channel_account_id ?? pageVP.channel_account_id);

    // Seed 3 leads: BN, VP, NULL branch
    leadBN = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("lead_bn"), "FACEBOOK", "Ứng viên BN", "0911111001",
        null, null, null, null, null, null, null, null, "ext_bn_1",
        JSON.stringify({ _bi_ingest_meta: { facebook_page_id: "fb_page_bn_401", entry_type: "LEAD_FORM" } }),
      ],
      CASTS.ingestExternal,
    );
    leadVP = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("lead_vp"), "FACEBOOK", "Ứng viên VP", "0922222002",
        null, null, null, null, null, null, null, null, "ext_vp_1",
        JSON.stringify({ _bi_ingest_meta: { facebook_page_id: "fb_page_vp_401", entry_type: "LEAD_FORM" } }),
      ],
      CASTS.ingestExternal,
    );
    leadNull = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("lead_null"), "FACEBOOK", "Ứng viên Chưa CN", "0933333003",
        null, null, null, null, null, null, null, null, "ext_null_1",
        JSON.stringify({}),
      ],
      CASTS.ingestExternal,
    );

    // Seed 2 conversations: BN & VP
    convBN = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "FACEBOOK_PAGE", "fb_page_bn_401", "psid_bn_401", "INBOUND_CUSTOMER",
        "TEXT", nextIdem("msg_bn"), "Xin việc Bắc Ninh", JSON.stringify({}),
        "Khách Chat BN", null, null, null, null, new Date().toISOString(),
      ],
      CASTS.ingestWebhook,
    );
    convVP = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "FACEBOOK_PAGE", "fb_page_vp_401", "psid_vp_401", "INBOUND_CUSTOMER",
        "TEXT", nextIdem("msg_vp"), "Xin việc Vĩnh Phúc", JSON.stringify({}),
        "Khách Chat VP", null, null, null, null, new Date().toISOString(),
      ],
      CASTS.ingestWebhook,
    );
    assert.ok(convBN.conversation_id);
    assert.ok(convVP.conversation_id);
  });

  after(async () => {
    await db?.end().catch(() => {});
    if (started && pgCtl && pgData) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("enforces admin-only scope management, resolves access flags, and prevents downgrading admins", async () => {
    // Non-admin cannot list or set scopes
    await expectRpcError(db, "crm_list_branch_leader_scopes_v1", [teleBN.auth, teleBN.app], CASTS.actorPair, "PT403");
    await expectRpcError(
      db,
      "crm_set_branch_leader_scopes_v1",
      [teleBN.auth, teleBN.app, leaderBN.app, [branchBN], nextIdem("deny")],
      CASTS.setBranchLeader,
      "PT403",
    );

    // Admin cannot assign branch scope to global admin
    await expectRpcError(
      db,
      "crm_set_branch_leader_scopes_v1",
      [OWNER.auth, OWNER.app, OWNER.app, [branchBN], nextIdem("adm_deny")],
      CASTS.setBranchLeader,
      "PT400",
      /CRM_TARGET_USER_INVALID/,
    );

    // Assign single branch to leaderBN and two branches to leaderMulti
    const setBN = await rpcOn(
      db,
      "crm_set_branch_leader_scopes_v1",
      [OWNER.auth, OWNER.app, leaderBN.app, [branchBN], nextIdem("set_bn")],
      CASTS.setBranchLeader,
    );
    assert.deepEqual(setBN.branch_ids, [branchBN]);

    const setMulti = await rpcOn(
      db,
      "crm_set_branch_leader_scopes_v1",
      [OWNER.auth, OWNER.app, leaderMulti.app, [branchBN, branchVP], nextIdem("set_multi")],
      CASTS.setBranchLeader,
    );
    assert.equal(setMulti.branch_ids.length, 2);

    const listed = await rpcOn(db, "crm_list_branch_leader_scopes_v1", [OWNER.auth, OWNER.app], CASTS.actorPair);
    assert.equal(listed.leaders.length, 2);

    // Verify resolved access flags
    const accBN = await rpcOn(db, "crm_resolve_actor_access", [leaderBN.auth, leaderBN.app], CASTS.actorPair);
    assert.equal(accBN.can_manage_crm, true);
    assert.equal(accBN.is_branch_scoped_manager, true);
    assert.deepEqual(accBN.managed_branch_ids, [branchBN]);
    assert.equal(accBN.can_admin_crm, false);

    const accMulti = await rpcOn(db, "crm_resolve_actor_access", [leaderMulti.auth, leaderMulti.app], CASTS.actorPair);
    assert.equal(accMulti.is_branch_scoped_manager, true);
    assert.equal(accMulti.managed_branch_ids.length, 2);

    const accOwner = await rpcOn(db, "crm_resolve_actor_access", [OWNER.auth, OWNER.app], CASTS.actorPair);
    assert.equal(accOwner.is_branch_scoped_manager, false);
  });

  it("hard-scopes leads, pool counts, detail, assign, recall, and stop-care by branch", async () => {
    const listBN = await rpcOn(
      db,
      "crm_list_care_cycles_v5",
      [leaderBN.auth, leaderBN.app, null, null, null, null, null, null, null, null, false, false, false, 1, 50, null, null, "ALL", "COMMON_POOL", null, null, false, false, null, null, null],
      CASTS.listCyclesV5,
    );
    const bnIds = listBN.items.map((x) => x.care_cycle_id);
    assert.ok(bnIds.includes(leadBN.care_cycle_id));
    assert.ok(!bnIds.includes(leadVP.care_cycle_id));
    assert.ok(!bnIds.includes(leadNull.care_cycle_id));
    assert.ok(listBN.items.every((x) => x.source_branch_id === branchBN));

    // Reject filtering foreign branch directly
    await expectRpcError(
      db,
      "crm_list_care_cycles_v5",
      [leaderBN.auth, leaderBN.app, null, null, null, null, null, null, null, null, false, false, false, 1, 20, null, null, "ALL", "COMMON_POOL", null, null, false, false, null, branchVP, null],
      CASTS.listCyclesV5,
      "PT403",
    );

    // Reject reading detail of VP lead or NULL-branch lead
    await expectRpcError(db, "crm_get_care_cycle_detail_v1", [leaderBN.auth, leaderBN.app, leadVP.care_cycle_id], CASTS.cycleDetail, "PT403");
    await expectRpcError(db, "crm_get_care_cycle_detail_v1", [leaderBN.auth, leaderBN.app, leadNull.care_cycle_id], CASTS.cycleDetail, "PT403");

    // Reject assigning VP lead or assigning BN lead to teleVP
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v3",
      [leaderBN.auth, leaderBN.app, "ASSIGN", [leadVP.care_cycle_id], teleBN.app, null, "try vp", nextIdem("avp"), "ALL", null, null, null, null, null, true, null],
      CASTS.assignClaimV3,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v3",
      [leaderBN.auth, leaderBN.app, "ASSIGN", [leadBN.care_cycle_id], teleVP.app, null, "try tvp", nextIdem("atvp"), "ALL", null, null, null, null, null, true, null],
      CASTS.assignClaimV3,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_manage_stop_care_v1",
      [leaderBN.auth, leaderBN.app, "MOVE_TO_STOP_CARE", [leadVP.care_cycle_id], "OTHER", "no access", nextIdem("scvp")],
      CASTS.stopCare,
      "PT403",
    );

    // Allow assigning BN lead to teleBN and recalling teleBN back to pool
    const assignOk = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [leaderBN.auth, leaderBN.app, "ASSIGN", [leadBN.care_cycle_id], teleBN.app, null, "assign bn", nextIdem("abn"), "ALL", null, null, null, null, null, true, null],
      CASTS.assignClaimV3,
    );
    assert.equal(assignOk.affected_count, 1);

    const recallOk = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [leaderBN.auth, leaderBN.app, "RECALL_TO_POOL", [], teleBN.app, null, "recall bn", nextIdem("rbn"), "ALL", null, null, null, null, null, true, null],
      CASTS.assignClaimV3,
    );
    assert.equal(recallOk.affected_count, 1);

    // Multi-branch leader sees both BN and VP, still blocked from NULL-branch lead
    const listMulti = await rpcOn(
      db,
      "crm_list_care_cycles_v5",
      [leaderMulti.auth, leaderMulti.app, null, null, null, null, null, null, null, null, false, false, false, 1, 50, null, null, "ALL", "COMMON_POOL", null, null, false, false, null, null, null],
      CASTS.listCyclesV5,
    );
    const multiIds = listMulti.items.map((x) => x.care_cycle_id);
    assert.ok(multiIds.includes(leadBN.care_cycle_id));
    assert.ok(multiIds.includes(leadVP.care_cycle_id));
    assert.ok(!multiIds.includes(leadNull.care_cycle_id));
  });

  it("hard-scopes omnichannel inbox and analytics summary by branch", async () => {
    const inboxBN = await rpcOn(
      db,
      "crm_list_conversations_v1",
      [leaderBN.auth, leaderBN.app, "ALL", null, null, false, null, 1, 50],
      CASTS.listConv,
    );
    const convIds = inboxBN.items.map((x) => x.conversation_id);
    assert.ok(convIds.includes(convBN.conversation_id));
    assert.ok(!convIds.includes(convVP.conversation_id));

    await expectRpcError(
      db,
      "crm_get_conversation_thread_v1",
      [leaderBN.auth, leaderBN.app, convVP.conversation_id, null, null, 20],
      CASTS.convThread,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_assign_or_claim_conversation_v1",
      [leaderBN.auth, leaderBN.app, "ASSIGN", convVP.conversation_id, teleBN.app, "try vp", nextIdem("acvp")],
      CASTS.assignConv,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_assign_or_claim_conversation_v1",
      [leaderBN.auth, leaderBN.app, "ASSIGN", convBN.conversation_id, teleVP.app, "try tvp", nextIdem("actvp")],
      CASTS.assignConv,
      "PT403",
    );

    const anBN = await rpcOn(
      db,
      "crm_get_analytics_summary_v1",
      [leaderBN.auth, leaderBN.app, null, null, null, null, null],
      CASTS.analyticsSummary,
    );
    const anOwner = await rpcOn(
      db,
      "crm_get_analytics_summary_v1",
      [OWNER.auth, OWNER.app, null, null, null, null, null],
      CASTS.analyticsSummary,
    );
    assert.ok(anBN.funnel.total_cycles < anOwner.funnel.total_cycles);
    assert.ok(anBN.by_branch.every((b) => b.branch_id === branchBN));
    assert.ok(anBN.bot_performance && typeof anBN.bot_performance.total_captures === "number");
    assert.ok(Array.isArray(anBN.bot_by_channel_account));
    assert.ok(Array.isArray(anBN.bot_by_fb_campaign));
    assert.ok(anOwner.bot_by_channel_account.length >= anBN.bot_by_channel_account.length);
    assert.ok(anBN.bot_by_channel_account.every((ch) => ch.branch_id === branchBN));
    const pageBNId = pageBN.channel_account?.channel_account_id ?? pageBN.channel_account_id;
    const pageVPId = pageVP.channel_account?.channel_account_id ?? pageVP.channel_account_id;
    assert.ok(anBN.bot_by_channel_account.some((ch) => ch.channel_account_id === pageBNId));
    assert.ok(anBN.bot_by_channel_account.every((ch) => ch.channel_account_id !== pageVPId));
    assert.ok(anOwner.bot_performance.total_captures >= anBN.bot_performance.total_captures);
  });

  it("lets branch leaders control weight & auto_dispatch_enabled only for their branch telesales and blocks global config writes", async () => {
    const weightsBN = await rpcOn(db, "crm_list_dispatch_weights_v1", [leaderBN.auth, leaderBN.app], CASTS.actorPair);
    assert.equal(weightsBN.can_edit_weights, true);
    assert.equal(weightsBN.can_manage_telesale, false);
    const wIds = weightsBN.items.map((x) => x.app_user_id);
    assert.deepEqual(wIds, [teleBN.app]);
    assert.ok(weightsBN.items[0].branch_ids.includes(branchBN));
    assert.ok(weightsBN.items[0].branch_names.includes("Chi nhánh Bắc Ninh"));

    // Can toggle auto_dispatch_enabled and update allocation_weight for teleBN
    const updated = await rpcOn(
      db,
      "crm_upsert_dispatch_weight_v2",
      [
        leaderBN.auth, leaderBN.app, teleBN.app, 2.5, false, 50,
        "Leader BN điều chỉnh", weightsBN.items[0].version, nextIdem("bl_wt_ok"), null,
      ],
      CASTS.upsertWeightV2,
    );
    assert.equal(Number(updated.weight.allocation_weight), 2.5);
    assert.equal(updated.weight.auto_dispatch_enabled, false);

    // Cannot edit teleVP
    await expectRpcError(
      db,
      "crm_upsert_dispatch_weight_v2",
      [leaderBN.auth, leaderBN.app, teleVP.app, 0, false, null, "deny", null, nextIdem("bl_wt_vp"), null],
      CASTS.upsertWeightV2,
      "PT403",
    );

    // Cannot toggle is_telesale
    await expectRpcError(
      db,
      "crm_upsert_dispatch_weight_v2",
      [leaderBN.auth, leaderBN.app, teleBN.app, 2.5, false, 50, "deny", updated.weight.version, nextIdem("bl_wt_tls"), false],
      CASTS.upsertWeightV2,
      "PT403",
    );

    // Cannot mutate global tags, campaigns, or policy
    await expectRpcError(
      db,
      "crm_upsert_tag_v1",
      [leaderBN.auth, leaderBN.app, null, null, "TEST_BL", "Tag BL", "sky", null, 0, true, nextIdem("bl_tag")],
      CASTS.upsertTag,
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_upsert_campaign_v1",
      [leaderBN.auth, leaderBN.app, null, null, "CMP_BL", "Camp BL", "FACEBOOK", null, null, null, true, nextIdem("bl_cmp")],
      CASTS.upsertCampaign,
      "PT403",
    );

    // Removing scopes immediately revokes branch leader access
    await rpcOn(
      db,
      "crm_set_branch_leader_scopes_v1",
      [OWNER.auth, OWNER.app, leaderBN.app, [], nextIdem("rm_bn")],
      CASTS.setBranchLeader,
    );
    const accAfter = await rpcOn(db, "crm_resolve_actor_access", [leaderBN.auth, leaderBN.app], CASTS.actorPair);
    assert.equal(accAfter.is_branch_scoped_manager, false);
    assert.equal(accAfter.can_manage_crm, false);
    assert.deepEqual(accAfter.managed_branch_ids, []);
  });

  it("Migration #402: reclaims expired priority cycles into branch pool, restricts auto-dispatch within branch, and preserves non-telesale branches", async () => {
    // Re-grant leaderBN -> [branchBN] for visibility assertions
    await rpcOn(
      db,
      "crm_set_branch_leader_scopes_v1",
      [OWNER.auth, OWNER.app, leaderBN.app, [branchBN], nextIdem("regrant_bn")],
      CASTS.setBranchLeader,
    );

    // Ensure teleBN is auto-dispatch enabled & weighted, teleVP is enabled in VP
    await db.query(
      `update public.crm_agent_dispatch_weights
          set is_telesale = true, auto_dispatch_enabled = true, allocation_weight = 1.0
        where app_user_id in ($1::uuid, $2::uuid)`,
      [teleBN.app, teleVP.app],
    );
    await db.query(
      `update public.crm_policy_settings set auto_weighted_dispatch_enabled = true where policy_key = 'DEFAULT'`,
    );

    // Create a second BN Telesale to verify auto-dispatch stays strictly inside BN
    const teleBN2 = await seedUser("telebn2", "Telesale BN 2", { branchId: branchBN });
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed telebn2'
         from public.authz_user_groups g where g.code = 'RECRUITER_OPERATIONS'`,
      [teleBN2.app],
    );
    await db.query(
      `insert into public.crm_agent_dispatch_weights (app_user_id, is_telesale, auto_dispatch_enabled, allocation_weight)
       values ($1::uuid, true, true, 5.0)
       on conflict (app_user_id) do update set is_telesale = true, auto_dispatch_enabled = true, allocation_weight = 5.0`,
      [teleBN2.app],
    );

    // Seed an offboarding lead assigned to teleBN with source_branch_id = NULL & expired priority window
    const cBN = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("off_bn"), "FACEBOOK", "NLĐ Nghỉ BN", "0988000101",
        null, null, null, null, null, null, null, null, null,
        JSON.stringify({ source: "test_off_bn" }),
      ],
      CASTS.ingestExternal,
    );
    await db.query(
      `update public.crm_care_cycles
          set latest_source_channel = 'OFFBOARDING',
              offboarding_origin_kind = 'HRP_DIRECT',
              source_branch_id = null,
              queue_state = 'ASSIGNED',
              assigned_app_user_id = $2::uuid,
              assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
              priority_reclaim_due_at = now() - interval '1 hour'
        where care_cycle_id = $1::uuid`,
      [cBN.care_cycle_id, teleBN.app],
    );

    // Run priority reclaim with teleBN2 turned OFF -> must stay QUEUED in BN pool (never jump to teleVP!)
    await db.query(
      `update public.crm_agent_dispatch_weights set auto_dispatch_enabled = false where app_user_id = $1::uuid`,
      [teleBN2.app],
    );
    await rpcOn(db, "crm_reclaim_expired_priority_cycles_internal_v1", [50], ["integer"]);

    const { rows: [bnAfter] } = await db.query(
      `select queue_state, source_branch_id, assigned_app_user_id from public.crm_care_cycles where care_cycle_id = $1::uuid`,
      [cBN.care_cycle_id],
    );
    assert.equal(bnAfter.queue_state, "QUEUED", "BN lead must stay QUEUED in BN pool when no other BN auto-dispatch telesale exists");
    assert.equal(bnAfter.source_branch_id, branchBN, "reclaimed BN lead must stamp source_branch_id = branchBN");
    assert.equal(bnAfter.assigned_app_user_id, null, "must never cross-branch auto-dispatch to teleVP");

    // Re-enable teleBN2 and reclaim a second expired BN lead -> must auto-dispatch strictly to teleBN2 (never teleVP!)
    await db.query(
      `update public.crm_agent_dispatch_weights set auto_dispatch_enabled = true where app_user_id = $1::uuid`,
      [teleBN2.app],
    );
    const cBNAuto = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("off_bn_auto"), "FACEBOOK", "NLĐ Nghỉ BN Auto", "0988000105",
        null, null, null, null, null, null, null, null, null,
        JSON.stringify({ source: "test_off_bn_auto" }),
      ],
      CASTS.ingestExternal,
    );
    await db.query(
      `update public.crm_care_cycles
          set latest_source_channel = 'OFFBOARDING',
              offboarding_origin_kind = 'HRP_DIRECT',
              source_branch_id = null,
              queue_state = 'ASSIGNED',
              assigned_app_user_id = $2::uuid,
              assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
              priority_reclaim_due_at = now() - interval '1 hour'
        where care_cycle_id = $1::uuid`,
      [cBNAuto.care_cycle_id, teleBN.app],
    );
    await rpcOn(db, "crm_reclaim_expired_priority_cycles_internal_v1", [50], ["integer"]);
    const { rows: [bnAutoAfter] } = await db.query(
      `select queue_state, source_branch_id, assigned_app_user_id from public.crm_care_cycles where care_cycle_id = $1::uuid`,
      [cBNAuto.care_cycle_id],
    );
    assert.equal(bnAutoAfter.queue_state, "ASSIGNED");
    assert.equal(bnAutoAfter.source_branch_id, branchBN);
    assert.equal(bnAutoAfter.assigned_app_user_id, teleBN2.app, "must auto-dispatch strictly to same-branch Telesale teleBN2");

    // Verify Branch Leader BN sees this reclaimed lead in Kho Lead chung
    const poolBN = await rpcOn(
      db,
      "crm_list_care_cycles_v5",
      [leaderBN.auth, leaderBN.app, "QUEUED", null, null, null, null, null, null, null, false, false, false, 1, 50, null, null, "ALL", "COMMON_POOL", null, null, false, false, null, null, null],
      CASTS.listCyclesV5,
    );
    assert.ok(poolBN.items.some((i) => i.care_cycle_id === cBN.care_cycle_id), "leaderBN must see reclaimed BN lead in Kho Lead chung");

    // Create a branch WITHOUT any Telesale (PHUHA) -> reclaim must NOT trap lead in branch-only pool
    const { rows: [ph] } = await db.query(
      `insert into public.attendance_branches (branch_code, display_name, branch_kind, active, updated_by_user_id)
       values ('PHUHA_T', 'Chi nhánh Phú Hà Test', 'BRANCH', true, $1::uuid)
       returning branch_id::text`,
      [OWNER.app],
    );
    const branchPH = ph.branch_id;
    const staffPH = await seedUser("staffph", "Staff PH", { branchId: branchPH });
    await db.query(
      `update public.crm_policy_settings set auto_weighted_dispatch_enabled = false where policy_key = 'DEFAULT'`,
    );
    const cPH = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("off_ph"), "FACEBOOK", "NLĐ Nghỉ PH", "0988000102",
        null, null, null, null, null, null, null, null, null,
        JSON.stringify({ source: "test_off_ph" }),
      ],
      CASTS.ingestExternal,
    );
    await db.query(
      `update public.crm_care_cycles
          set latest_source_channel = 'OFFBOARDING',
              offboarding_origin_kind = 'HRP_DIRECT',
              source_branch_id = null,
              queue_state = 'ASSIGNED',
              assigned_app_user_id = $2::uuid,
              assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
              priority_reclaim_due_at = now() - interval '1 hour'
        where care_cycle_id = $1::uuid`,
      [cPH.care_cycle_id, staffPH.app],
    );
    await rpcOn(db, "crm_reclaim_expired_priority_cycles_internal_v1", [50], ["integer"]);
    const { rows: [phAfter] } = await db.query(
      `select queue_state, source_branch_id from public.crm_care_cycles where care_cycle_id = $1::uuid`,
      [cPH.care_cycle_id],
    );
    assert.equal(phAfter.queue_state, "QUEUED");
    assert.equal(phAfter.source_branch_id, null, "branch without Telesale must preserve existing global pool behavior");

    // Verify RECALL_TO_POOL stamps source_branch_id from assigned owner's branch
    const cRec = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("off_rec"), "FACEBOOK", "NLĐ Thu Hồi BN", "0988000103",
        null, null, null, null, null, null, null, null, null,
        JSON.stringify({ source: "test_recall_bn" }),
      ],
      CASTS.ingestExternal,
    );
    await db.query(
      `update public.crm_care_cycles set latest_source_channel = 'OFFBOARDING', offboarding_origin_kind = 'HRP_DIRECT', source_branch_id = null, queue_state = 'ASSIGNED', assigned_app_user_id = $2::uuid where care_cycle_id = $1::uuid`,
      [cRec.care_cycle_id, teleBN.app],
    );
    await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [OWNER.auth, OWNER.app, "RECALL_TO_POOL", [cRec.care_cycle_id], null, null, "Thu hồi về kho BN", nextIdem("rec_bn"), null, null, null, null, null, null, null, null],
      CASTS.assignClaimV3,
    );
    const { rows: [recAfter] } = await db.query(
      `select queue_state, source_branch_id from public.crm_care_cycles where care_cycle_id = $1::uuid`,
      [cRec.care_cycle_id],
    );
    assert.equal(recAfter.queue_state, "QUEUED");
    assert.equal(recAfter.source_branch_id, branchBN, "RECALL_TO_POOL must stamp source_branch_id from previous owner branch");

    // Verify crm_create_manual_lead_v1 stamps creator's branch
    const createdManual = await rpcOn(
      db,
      "crm_create_manual_lead_v1",
      [teleBN.auth, teleBN.app, "Lead Tay BN", "0988000104", "MANUAL", null, null, null, null, null, null, null, null, true, false, nextIdem("man_bn")],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid", "uuid", "text", "text", "integer", "text", "boolean", "boolean", "text"],
    );
    const { rows: [manRow] } = await db.query(
      `select source_branch_id from public.crm_care_cycles where care_cycle_id = $1::uuid`,
      [createdManual.care_cycle_id],
    );
    assert.equal(manRow.source_branch_id, branchBN, "manual lead created by BN user must stamp source_branch_id = branchBN");

    // Verify Admin/BoD manual transfer of NULL-branch QUEUED lead -> branchBN
    const cTransfer = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("tb_null"), "FACEBOOK", "Lead Sót Kho Tổng", "0988000109",
        null, null, null, null, null, null, null, null, null,
        JSON.stringify({}),
      ],
      CASTS.ingestExternal,
    );
    await db.query(
      `update public.crm_care_cycles
          set source_branch_id = null,
              queue_state = 'QUEUED',
              assigned_app_user_id = null,
              assigned_person_id = null,
              assigned_at = null,
              assignment_origin = null,
              archived_to_stop_care = false
        where care_cycle_id = $1::uuid`,
      [cTransfer.care_cycle_id],
    );
    await expectRpcError(
      db,
      "crm_transfer_cycles_to_branch_v1",
      [leaderBN.auth, leaderBN.app, [cTransfer.care_cycle_id], branchBN, "leader denied", nextIdem("tb_deny_ldr")],
      ["uuid", "uuid", "uuid[]", "uuid", "text", "text"],
      "PT403",
    );
    await expectRpcError(
      db,
      "crm_transfer_cycles_to_branch_v1",
      [teleBN.auth, teleBN.app, [cTransfer.care_cycle_id], branchBN, "agent denied", nextIdem("tb_deny_agt")],
      ["uuid", "uuid", "uuid[]", "uuid", "text", "text"],
      "PT403",
    );
    const tbRes = await rpcOn(
      db,
      "crm_transfer_cycles_to_branch_v1",
      [OWNER.auth, OWNER.app, [cTransfer.care_cycle_id], branchBN, "Chuyển lead sót về BN", nextIdem("tb_ok")],
      ["uuid", "uuid", "uuid[]", "uuid", "text", "text"],
    );
    assert.equal(tbRes.affected_count, 1);
    assert.equal(tbRes.target_branch_id, branchBN);

    const { rows: [tbEv] } = await db.query(
      `select event_kind from public.crm_assignment_events where care_cycle_id = $1::uuid order by created_at desc limit 1`,
      [cTransfer.care_cycle_id],
    );
    assert.equal(tbEv.event_kind, "TRANSFER_BRANCH_POOL");

    const poolBNAfterTb = await rpcOn(
      db,
      "crm_list_care_cycles_v5",
      [leaderBN.auth, leaderBN.app, "QUEUED", null, null, null, null, null, null, null, false, false, false, 1, 50, null, null, "ALL", "COMMON_POOL", null, null, false, false, null, null, null],
      CASTS.listCyclesV5,
    );
    assert.ok(poolBNAfterTb.items.some((i) => i.care_cycle_id === cTransfer.care_cycle_id), "leaderBN must see lead transferred by Admin into BN pool");
  });
});
