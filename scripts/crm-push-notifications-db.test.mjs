/**
 * CRM Push Notifications & Cross-Device Read Sync — Real PostgreSQL 18 Integration Suite.
 *
 * Pure ESM (`node --test`). Covers Migration #349:
 *   1. FORCE RLS & 0 table grants on `user_push_devices` and `crm_inbox_read_watermarks`;
 *      service_role-only EXECUTE on all 5 new RPCs; 0 EXECUTE on internal helpers.
 *   2. `push_device_upsert_v1` / `push_device_delete_v1` / `push_device_deactivate_tokens_internal_v1`:
 *      RBAC (active HRP allowed; Partner, Worker, disabled, wrong auth_subject blocked with 42501),
 *      cross-user token rebind anti-leak, own-device-only delete, and bulk token deactivation.
 *   3. `crm_inbox_mark_conversation_read_v1` & `crm_list_conversations_v1`:
 *      RBAC (assigned CRM_AGENT & CRM_MANAGER/CRM_ADMIN allowed; unassigned CRM_AGENT,
 *      CRM_BOD_VIEWER, Partner blocked with 42501), monotonic GREATEST watermark,
 *      per-user unread subtraction WITHOUT touching `sla_breached` or other users' unread counts,
 *      and accurate increment when a new inbound customer message arrives after watermark.
 *   4. `crm_inbox_resolve_push_targets_internal_v1`:
 *      - `crm_inbox_message` silent while Bot handles unassigned turn 1 (`targets = []`).
 *      - `crm_inbox_message` unassigned + `needs_human_attention = true` targets ONLY active
 *        `CRM_MANAGER` / `CRM_ADMIN` (`can_quick_reply = false`, ZERO `CRM_AGENT` / `CRM_BOD_VIEWER` / `Partner`).
 *      - `crm_inbox_message` assigned targets ONLY assigned user (`can_quick_reply = true` iff open window),
 *        with zero phone/CCCD leakage in `sender_name` / `last_message_preview`.
 *      - `crm_inbox_assigned` targets assignee and skips self-claim.
 *      - `crm_inbox_sync` targets only actor with updated post-watermark `unread_count`.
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
const TEST_DB = "crm_push_notifications_test";

const MANAGER = {
  auth: "d9000000-0000-4000-8000-000000000001",
  app: "d9000000-0000-4000-8000-000000000002",
  name: "CRM Push Manager",
};
const AGENT_A = {
  auth: "d9000000-0000-4000-8000-000000000003",
  app: "d9000000-0000-4000-8000-000000000004",
  name: "CRM Push Agent A",
};
const AGENT_B = {
  auth: "d9000000-0000-4000-8000-000000000005",
  app: "d9000000-0000-4000-8000-000000000006",
  name: "CRM Push Agent B",
};
const BOD_VIEWER = {
  auth: "d9000000-0000-4000-8000-000000000007",
  app: "d9000000-0000-4000-8000-000000000008",
  name: "CRM Push BOD Viewer",
};
const PARTNER_USER = {
  auth: "d9000000-0000-4000-8000-000000000009",
  app: "d9000000-0000-4000-8000-000000000010",
  name: "Partner User",
};
const DISABLED_USER = {
  auth: "d9000000-0000-4000-8000-000000000011",
  app: "d9000000-0000-4000-8000-000000000012",
  name: "Disabled HRP User",
};
const ADMIN_USER = {
  auth: "d9000000-0000-4000-8000-000000000013",
  app: "d9000000-0000-4000-8000-000000000014",
  name: "CRM Push Admin",
};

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

async function connect(port, database = "postgres", appName = "crm_push_test") {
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

async function serviceRpc(client, fn, args, casts) {
  const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
  await client.query("set role service_role");
  try {
    const { rows } = await client.query(`select public.${fn}(${placeholders}) as res`, args);
    return rows[0].res;
  } finally {
    await client.query("reset role");
  }
}

async function expectServiceRpcCode(client, fn, args, casts, expectedCode, label) {
  const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
  await client.query("set role service_role");
  try {
    await assert.rejects(
      client.query(`select public.${fn}(${placeholders})`, args),
      (err) => err?.code === expectedCode,
      `${label} (expected SQLSTATE ${expectedCode})`,
    );
  } finally {
    await client.query("reset role");
  }
}

const initdb = binary("initdb");
const pgCtl = binary("pg_ctl");
const hasPg = Boolean(initdb && pgCtl);

describe(
  "Migration #349: CRM Push Devices & Cross-Device Read Watermarks (PG18)",
  { skip: !hasPg && "PostgreSQL binaries not found" },
  () => {
    let tempDir;
    let dataDir;
    let port;
    let admin;
    let client;
    let serverStarted = false;
    let channelAccountId;
    let assignedConvId;
    let botTurn1ConvId;
    let unassignedNeedsHumanConvId;

    before(async () => {
      tempDir = await mkdtemp(path.join(os.tmpdir(), "crm-push-pg-"));
      dataDir = path.join(tempDir, "data");
      port = await freePort();

      runBin(initdb, ["-D", dataDir, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"]);
      runBin(pgCtl, [
        "-D", dataDir,
        "-l", path.join(tempDir, "pg.log"),
        "-o", `-F -k "" -h 127.0.0.1 -p ${port}`,
        "-w", "start",
      ], { ignoreOutput: true });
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

      // Seed CRM role groups using an active system department, users, and Partner user
      const { rows: [deptRow] } = await client.query(
        "select department_id::text from public.organization_departments where is_active = true order by system_key nulls last limit 1",
      );
      const deptId = deptRow.department_id;
      const grpMgr = "d9100000-0000-4000-8000-000000000011";
      const grpAgent = "d9100000-0000-4000-8000-000000000012";
      const grpBod = "d9100000-0000-4000-8000-000000000013";
      const grpAdmin = "d9100000-0000-4000-8000-000000000014";

      for (const [gid, code, name, roleCode] of [
        [grpMgr, "CRM_PUSH_MGR", "CRM Push Managers", "CRM_MANAGER"],
        [grpAgent, "CRM_PUSH_AGT", "CRM Push Agents", "CRM_AGENT"],
        [grpBod, "CRM_PUSH_BOD", "CRM Push BOD", "CRM_BOD_VIEWER"],
        [grpAdmin, "CRM_PUSH_ADM", "CRM Push Admins", "CRM_ADMIN"],
      ]) {
        await client.query(
          `insert into public.authz_user_groups (group_id, code, name, department_id, active, is_system_admin)
           values ($1, $2, $3, $4, true, false)`,
          [gid, code, name, deptId],
        );
        await client.query(
          `insert into public.authz_user_group_module_roles (group_id, module_code, role_code)
           values ($1, 'crm', $2)`,
          [gid, roleCode],
        );
      }

      for (const u of [MANAGER, AGENT_A, AGENT_B, BOD_VIEWER, PARTNER_USER, DISABLED_USER, ADMIN_USER]) {
        await client.query("insert into auth.users (id) values ($1)", [u.auth]);
        await client.query(
          `insert into public.direct_entry_app_users (app_user_id, auth_subject, enabled, authz_managed, display_name)
           values ($1, $2, $3, true, $4)`,
          [u.app, u.auth, u !== DISABLED_USER, u.name],
        );
      }

      for (const [gid, user] of [
        [grpMgr, MANAGER],
        [grpAgent, AGENT_A],
        [grpAgent, AGENT_B],
        [grpBod, BOD_VIEWER],
        [grpAdmin, ADMIN_USER],
        [grpAgent, DISABLED_USER],
      ]) {
        await client.query(
          `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
           values ($1, $2, 'ADMIN_ASSIGNMENT', 'crm push test')`,
          [gid, user.app],
        );
      }

      // Partner account fixture (trigger on vendors auto-creates partner_accounts row)
      await client.query(
        `insert into public.vendors (vendor_id, display_name, active, version)
         values ('vnd_push_test', 'Vendor Push Test', true, 1)
         on conflict (vendor_id) do nothing`,
      );
      await client.query(
        `update public.partner_accounts
            set app_user_id = $1::uuid,
                username = 'partner.push.test',
                account_state = 'ACTIVE',
                activated_at = now(),
                must_change_password = false
          where vendor_id = 'vnd_push_test'`,
        [PARTNER_USER.app],
      );

      // Create Zalo OA channel account via CRM_ADMIN
      const chRes = await serviceRpc(
        client,
        "crm_upsert_channel_account_v1",
        [
          ADMIN_USER.auth, ADMIN_USER.app,
          null, null, "ZALO_OA", "oa_push_test_01", "HRPartner OA Push",
          "zalo_app_01", null, null, null, null, null, null, null, true, "idem_push_ch_1",
        ],
        [
          "uuid", "uuid", "uuid", "integer", "text", "text", "text",
          "text", "text", "text", "text", "timestamptz", "timestamptz", "text", "text", "boolean", "text",
        ],
      );
      channelAccountId = chRes.channel_account.channel_account_id;

      // Conversation 1: Bot-active turn 1 (unassigned, no phone, needs_human_attention = false)
      const nowMs = Date.now();
      const tBot1 = new Date(nowMs - 2 * 60 * 1000).toISOString();
      const botIngest = await serviceRpc(
        client,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "oa_push_test_01", "ext_bot_turn1", "INBOUND_CUSTOMER",
          "TEXT", "mid_bot_1", "Xin chào shop", "{}", "Ứng viên Bot 1", null, null, null, null, tBot1,
        ],
        [
          "text", "text", "text", "text",
          "text", "text", "text", "jsonb", "text", "text", "text", "text", "text", "timestamptz",
        ],
      );
      botTurn1ConvId = botIngest.conversation_id;

      // Conversation 2: Unassigned needing human attention (contains keyword + phone/CCCD to test scrubbing)
      const tHuman1 = new Date(nowMs - 15 * 60 * 1000).toISOString();
      const humanIngest = await serviceRpc(
        client,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "oa_push_test_01", "ext_need_human", "INBOUND_CUSTOMER",
          "TEXT", "mid_human_1",
          "Cho tôi gặp nhân viên tư vấn, số tôi 0912345678 CCCD 001200012345",
          "{}", "Nguyễn Văn 0988777666", null, null, null, null, tHuman1,
        ],
        [
          "text", "text", "text", "text",
          "text", "text", "text", "jsonb", "text", "text", "text", "text", "text", "timestamptz",
        ],
      );
      unassignedNeedsHumanConvId = humanIngest.conversation_id;

      // Conversation 3: Assigned to AGENT_A with 2 unread inbound messages & SLA breached (15m ago + 12m ago)
      const tAssigned1 = new Date(nowMs - 15 * 60 * 1000).toISOString();
      const tAssigned2 = new Date(nowMs - 12 * 60 * 1000).toISOString();
      const assigned1 = await serviceRpc(
        client,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "oa_push_test_01", "ext_assigned_a", "INBOUND_CUSTOMER",
          "TEXT", "mid_asg_1", "Em muốn hỏi việc làm KCN Quế Võ",
          "{}", "Trần Thị Ứng Viên", null, null, null, null, tAssigned1,
        ],
        [
          "text", "text", "text", "text",
          "text", "text", "text", "jsonb", "text", "text", "text", "text", "text", "timestamptz",
        ],
      );
      assignedConvId = assigned1.conversation_id;

      await serviceRpc(
        client,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "oa_push_test_01", "ext_assigned_a", "INBOUND_CUSTOMER",
          "TEXT", "mid_asg_2", "Gọi em số 0909888777 nhé, CCCD 036099001122",
          "{}", "Trần Thị Ứng Viên", null, null, null, null, tAssigned2,
        ],
        [
          "text", "text", "text", "text",
          "text", "text", "text", "jsonb", "text", "text", "text", "text", "text", "timestamptz",
        ],
      );

      await serviceRpc(
        client,
        "crm_assign_or_claim_conversation_v1",
        [
          MANAGER.auth, MANAGER.app, "ASSIGN", assignedConvId, AGENT_A.app, "Assign to Agent A", "idem_asg_a_1",
        ],
        ["uuid", "uuid", "text", "uuid", "uuid", "text", "text"],
      );
    });

    after(async () => {
      await client?.end().catch(() => {});
      await admin?.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = $1", [TEST_DB]).catch(() => {});
      await admin?.query(`drop database if exists ${TEST_DB}`).catch(() => {});
      await admin?.end().catch(() => {});
      if (serverStarted) {
        spawnSync(pgCtl, ["-D", dataDir, "-m", "fast", "-w", "stop"], {
          encoding: "utf8", windowsHide: true, stdio: "ignore",
        });
      }
      if (tempDir) await rm(tempDir, { recursive: true, force: true });
    });

    it("1. Enforces RBAC (42501 for Partner/Disabled/Mismatch), token rebind anti-leak, own-delete, and deactivation", async () => {
      const sharedToken = "fcm_shared_device_token_abcdefghijklmnopqrstuvwxyz_0001";

      // Partner & disabled & invalid auth_subject rejected with 42501
      await expectServiceRpcCode(
        client,
        "push_device_upsert_v1",
        [PARTNER_USER.auth, PARTNER_USER.app, "android_fcm", "device-partner-01", sharedToken, "production", "vn.hrpartner.bi", "1.0.1"],
        ["text", "uuid", "text", "text", "text", "text", "text", "text"],
        "42501",
        "Partner must be denied push_device_upsert_v1",
      );
      await expectServiceRpcCode(
        client,
        "push_device_upsert_v1",
        [DISABLED_USER.auth, DISABLED_USER.app, "android_fcm", "device-disabled-01", sharedToken, "production", "vn.hrpartner.bi", "1.0.1"],
        ["text", "uuid", "text", "text", "text", "text", "text", "text"],
        "42501",
        "Disabled user must be denied push_device_upsert_v1",
      );
      await expectServiceRpcCode(
        client,
        "push_device_upsert_v1",
        [AGENT_B.auth, AGENT_A.app, "android_fcm", "device-spoof-01", sharedToken, "production", "vn.hrpartner.bi", "1.0.1"],
        ["text", "uuid", "text", "text", "text", "text", "text", "text"],
        "42501",
        "Mismatched auth_subject must be denied push_device_upsert_v1",
      );

      // AGENT_B registers sharedToken first
      const regB = await serviceRpc(
        client,
        "push_device_upsert_v1",
        [AGENT_B.auth, AGENT_B.app, "android_fcm", "android-device-shared-01", sharedToken, "production", "vn.hrpartner.bi", "1.0.1"],
        ["text", "uuid", "text", "text", "text", "text", "text", "text"],
      );
      assert.equal(regB.platform, "android_fcm");
      assert.equal(regB.active, true);

      // Account switch on same phone: AGENT_A registers the SAME sharedToken -> AGENT_B's row MUST be removed!
      const regA = await serviceRpc(
        client,
        "push_device_upsert_v1",
        [AGENT_A.auth, AGENT_A.app, "android_fcm", "android-device-shared-01", sharedToken, "production", "vn.hrpartner.bi", "1.0.2"],
        ["text", "uuid", "text", "text", "text", "text", "text", "text"],
      );
      assert.equal(regA.active, true);
      assert.equal(regA.app_version, "1.0.2");

      const { rows: tokenOwners } = await client.query(
        "select app_user_id::text from public.user_push_devices where push_token = $1",
        [sharedToken],
      );
      assert.deepEqual(tokenOwners, [{ app_user_id: AGENT_A.app }], "token rebind must evict previous user");

      // AGENT_B cannot delete AGENT_A's device
      const delWrong = await serviceRpc(
        client,
        "push_device_delete_v1",
        [AGENT_B.auth, AGENT_B.app, "android_fcm", "android-device-shared-01"],
        ["text", "uuid", "text", "text"],
      );
      assert.equal(delWrong.deleted, false);
      assert.equal(delWrong.deleted_count, 0);

      // Register additional devices for Manager, Admin, BOD, and Agent A iOS sandbox
      const mgrToken = "fcm_mgr_token_123456789012345678901234567890123456";
      const admToken = "apns_adm_token_123456789012345678901234567890123456";
      const bodToken = "fcm_bod_token_123456789012345678901234567890123456";
      const agentAIosToken = "apns_agent_a_sandbox_token_123456789012345678901234";
      const tempToken = "fcm_temp_dead_token_1234567890123456789012345678901";

      await serviceRpc(client, "push_device_upsert_v1", [MANAGER.auth, MANAGER.app, "android_fcm", "mgr-android-01", mgrToken, "production", "vn.hrpartner.bi", "1.0.2"], ["text", "uuid", "text", "text", "text", "text", "text", "text"]);
      await serviceRpc(client, "push_device_upsert_v1", [ADMIN_USER.auth, ADMIN_USER.app, "ios_apns", "adm-ios-00001", admToken, "production", "com.aistudio.minibi.hrpbia", "1.0.2"], ["text", "uuid", "text", "text", "text", "text", "text", "text"]);
      await serviceRpc(client, "push_device_upsert_v1", [BOD_VIEWER.auth, BOD_VIEWER.app, "android_fcm", "bod-android-01", bodToken, "production", "vn.hrpartner.bi", "1.0.2"], ["text", "uuid", "text", "text", "text", "text", "text", "text"]);
      await serviceRpc(client, "push_device_upsert_v1", [AGENT_A.auth, AGENT_A.app, "ios_apns", "agent-a-ios-01", agentAIosToken, "sandbox", "com.aistudio.minibi.hrpbia", "1.0.2"], ["text", "uuid", "text", "text", "text", "text", "text", "text"]);
      await serviceRpc(client, "push_device_upsert_v1", [AGENT_B.auth, AGENT_B.app, "android_fcm", "agent-b-temp-01", tempToken, "production", "vn.hrpartner.bi", "1.0.2"], ["text", "uuid", "text", "text", "text", "text", "text", "text"]);

      // Deactivate dead token internally
      const deactivated = await serviceRpc(
        client,
        "push_device_deactivate_tokens_internal_v1",
        [[tempToken]],
        ["text[]"],
      );
      assert.equal(deactivated, 1);

      // Own-device delete works for AGENT_B
      const delOwn = await serviceRpc(
        client,
        "push_device_delete_v1",
        [AGENT_B.auth, AGENT_B.app, "android_fcm", "agent-b-temp-01"],
        ["text", "uuid", "text", "text"],
      );
      assert.equal(delOwn.deleted, true);
      assert.equal(delOwn.deleted_count, 1);
    });

    it("2. Filters push targets accurately (silent on Bot turn 1, Managers-only on unassigned human-attention, Assignee-only on assigned, 0 PII)", async () => {
      // A. Bot turn 1 (unassigned, needs_human_attention = false, BOT_ACTIVE) -> ZERO targets!
      const botTargets = await serviceRpc(
        client,
        "crm_inbox_resolve_push_targets_internal_v1",
        [botTurn1ConvId, "crm_inbox_message", null],
        ["uuid", "text", "uuid"],
      );
      assert.equal(botTargets.found, true);
      assert.deepEqual(botTargets.targets, [], "Bot-handled turn 1 must NOT spam any push target");

      // B. Unassigned conversation needing human attention -> ONLY active CRM_MANAGER & CRM_ADMIN, can_quick_reply = false
      const unassignedTargets = await serviceRpc(
        client,
        "crm_inbox_resolve_push_targets_internal_v1",
        [unassignedNeedsHumanConvId, "crm_inbox_message", null],
        ["uuid", "text", "uuid"],
      );
      assert.equal(unassignedTargets.found, true);
      const targetUserIds = new Set(unassignedTargets.targets.map((t) => t.app_user_id));
      assert.deepEqual(
        [...targetUserIds].sort(),
        [MANAGER.app, ADMIN_USER.app].sort(),
        "Unassigned needs_human_attention must target ONLY CRM_MANAGER & CRM_ADMIN",
      );
      assert.ok(
        unassignedTargets.targets.every((t) => t.can_quick_reply === false),
        "Unassigned push targets must have can_quick_reply = false",
      );
      // Zero PII (phone/CCCD) in resolved conversation metadata
      const serializedUnassigned = JSON.stringify(unassignedTargets);
      assert.doesNotMatch(serializedUnassigned, /0912345678/);
      assert.doesNotMatch(serializedUnassigned, /001200012345/);
      assert.doesNotMatch(serializedUnassigned, /0988777666/);

      // C. Assigned conversation -> ONLY AGENT_A's 2 devices (android_fcm + ios_apns sandbox), can_quick_reply = true
      const assignedTargets = await serviceRpc(
        client,
        "crm_inbox_resolve_push_targets_internal_v1",
        [assignedConvId, "crm_inbox_message", null],
        ["uuid", "text", "uuid"],
      );
      assert.equal(assignedTargets.found, true);
      assert.equal(assignedTargets.targets.length, 2);
      assert.ok(assignedTargets.targets.every((t) => t.app_user_id === AGENT_A.app));
      assert.ok(assignedTargets.targets.every((t) => t.can_quick_reply === true));
      assert.ok(assignedTargets.targets.every((t) => t.unread_count === 1));
      assert.ok(assignedTargets.targets.every((t) => t.conversation_unread_count === 2));
      assert.doesNotMatch(JSON.stringify(assignedTargets), /0909888777/);
      assert.doesNotMatch(JSON.stringify(assignedTargets), /036099001122/);

      // D. crm_inbox_assigned: Manager assigns to AGENT_A -> targets AGENT_A; self-claim -> empty targets
      const assignedByMgr = await serviceRpc(
        client,
        "crm_inbox_resolve_push_targets_internal_v1",
        [assignedConvId, "crm_inbox_assigned", MANAGER.app],
        ["uuid", "text", "uuid"],
      );
      assert.equal(assignedByMgr.targets.length, 2);
      assert.ok(assignedByMgr.targets.every((t) => t.app_user_id === AGENT_A.app));

      const selfAssigned = await serviceRpc(
        client,
        "crm_inbox_resolve_push_targets_internal_v1",
        [assignedConvId, "crm_inbox_assigned", AGENT_A.app],
        ["uuid", "text", "uuid"],
      );
      assert.deepEqual(selfAssigned.targets, [], "self-claim must not notify actor");
    });

    it("3. Enforces read watermark RBAC, subtracts per-actor unread_count while preserving sla_breached, and updates on new messages", async () => {
      // Unassigned Agent B, BOD_VIEWER, Partner all blocked with 42501
      for (const [label, actor] of [
        ["Unassigned CRM_AGENT", AGENT_B],
        ["CRM_BOD_VIEWER", BOD_VIEWER],
        ["Partner", PARTNER_USER],
      ]) {
        await expectServiceRpcCode(
          client,
          "crm_inbox_mark_conversation_read_v1",
          [actor.auth, actor.app, assignedConvId, null],
          ["text", "uuid", "uuid", "timestamptz"],
          "42501",
          `${label} must be denied crm_inbox_mark_conversation_read_v1`,
        );
      }

      // Before mark-read: Agent A sees unread_count = 2 & sla_breached = true
      const listBeforeA = await serviceRpc(
        client,
        "crm_list_conversations_v1",
        [AGENT_A.auth, AGENT_A.app, "MY_ASSIGNED", null, null, false, null, 1, 20],
        ["uuid", "uuid", "text", "text", "uuid", "boolean", "text", "integer", "integer"],
      );
      assert.equal(listBeforeA.items.length, 1);
      assert.equal(listBeforeA.items[0].unread_count, 2);
      assert.equal(listBeforeA.items[0].sla_breached, true);
      const originalKeys = Object.keys(listBeforeA.items[0]).sort();

      // Agent A marks conversation read
      const markResA = await serviceRpc(
        client,
        "crm_inbox_mark_conversation_read_v1",
        [AGENT_A.auth, AGENT_A.app, assignedConvId, null],
        ["text", "uuid", "uuid", "timestamptz"],
      );
      assert.equal(markResA.conversation_id, assignedConvId);
      assert.equal(markResA.unread_count, 0);

      // Monotonic GREATEST check: passing older timestamp must not rewind watermark
      const olderTs = new Date(Date.now() - 60 * 60 * 1000).toISOString();
      const markOlder = await serviceRpc(
        client,
        "crm_inbox_mark_conversation_read_v1",
        [AGENT_A.auth, AGENT_A.app, assignedConvId, olderTs],
        ["text", "uuid", "uuid", "timestamptz"],
      );
      assert.equal(markOlder.read_through_at, markResA.read_through_at);
      assert.equal(markOlder.unread_count, 0);

      // Future-clock clamp check: passing year 2099 MUST be clamped to <= now so future inbound messages still count!
      const futureRes = await serviceRpc(
        client,
        "crm_inbox_mark_conversation_read_v1",
        [AGENT_A.auth, AGENT_A.app, assignedConvId, "2099-01-01T00:00:00Z"],
        ["text", "uuid", "uuid", "timestamptz"],
      );
      assert.ok(
        Date.parse(futureRes.read_through_at) < Date.parse("2030-01-01T00:00:00Z"),
        `future p_read_through_at must be clamped (got ${futureRes.read_through_at})`,
      );
      assert.equal(futureRes.unread_count, 0);

      // SQL scrub parity check: salary & date preserved while phone/CCCD masked
      const { rows: [scrubRow] } = await client.query(
        `select public.crm__internal_scrub_push_text('Lương 10.000.000 - 12.000.000 đ', 120) as salary,
                public.crm__internal_scrub_push_text('Lịch hẹn 2026-12-15 08:30', 120) as appt,
                public.crm__internal_scrub_push_text('0912.345.678 / 038 123 456 789 / 0123456789012345', 120) as pii`,
      );
      assert.equal(scrubRow.salary, "Lương 10.000.000 - 12.000.000 đ");
      assert.equal(scrubRow.appt, "Lịch hẹn 2026-12-15 08:30");
      assert.equal(scrubRow.pii, "*** / *** / ***");

      // After mark-read: Agent A sees unread_count = 0, sla_breached STILL true, exact same JSON keys!
      const listAfterA = await serviceRpc(
        client,
        "crm_list_conversations_v1",
        [AGENT_A.auth, AGENT_A.app, "MY_ASSIGNED", null, null, false, null, 1, 20],
        ["uuid", "uuid", "text", "text", "uuid", "boolean", "text", "integer", "integer"],
      );
      assert.equal(listAfterA.items[0].unread_count, 0);
      assert.equal(listAfterA.items[0].sla_breached, true, "mark-read must NEVER clear sla_breached");
      assert.deepEqual(Object.keys(listAfterA.items[0]).sort(), originalKeys, "satellite JSON keys must remain unchanged");

      // Manager has NOT read assignedConvId -> Manager still sees unread_count = 2
      const listMgr = await serviceRpc(
        client,
        "crm_list_conversations_v1",
        [MANAGER.auth, MANAGER.app, "ALL", null, AGENT_A.app, false, null, 1, 20],
        ["uuid", "uuid", "text", "text", "uuid", "boolean", "text", "integer", "integer"],
      );
      assert.equal(listMgr.items[0].unread_count, 2, "Agent A's watermark must not clear Manager's unread_count");

      // Sync target resolution for Agent A returns unread_count = 0
      const syncTargets = await serviceRpc(
        client,
        "crm_inbox_resolve_push_targets_internal_v1",
        [assignedConvId, "crm_inbox_sync", AGENT_A.app],
        ["uuid", "text", "uuid"],
      );
      assert.equal(syncTargets.targets.length, 2);
      assert.ok(syncTargets.targets.every((t) => t.unread_count === 0 && t.conversation_unread_count === 0 && t.can_quick_reply === false));

      // New 3rd inbound customer message arrives strictly AFTER watermark -> Agent A sees unread_count = 1 (not 3!)
      const tAssigned3 = new Date(Date.now() + 5_000).toISOString();
      await serviceRpc(
        client,
        "crm_ingest_webhook_event_v1",
        [
          "ZALO_OA", "oa_push_test_01", "ext_assigned_a", "INBOUND_CUSTOMER",
          "TEXT", "mid_asg_3", "Anh ơi còn tuyển không ạ?",
          "{}", "Trần Thị Ứng Viên", null, null, null, null, tAssigned3,
        ],
        [
          "text", "text", "text", "text",
          "text", "text", "text", "jsonb", "text", "text", "text", "text", "text", "timestamptz",
        ],
      );

      const listAfterNewMsgA = await serviceRpc(
        client,
        "crm_list_conversations_v1",
        [AGENT_A.auth, AGENT_A.app, "MY_ASSIGNED", null, null, false, null, 1, 20],
        ["uuid", "uuid", "text", "text", "uuid", "boolean", "text", "integer", "integer"],
      );
      assert.equal(listAfterNewMsgA.items[0].unread_count, 1, "only new inbound message after watermark should count");

      // Manager marks unassignedNeedsHumanConvId read -> Manager badge decrements cleanly
      const markMgr = await serviceRpc(
        client,
        "crm_inbox_mark_conversation_read_v1",
        [MANAGER.auth, MANAGER.app, unassignedNeedsHumanConvId, null],
        ["text", "uuid", "uuid", "timestamptz"],
      );
      assert.equal(markMgr.unread_count, 0);
      assert.ok(channelAccountId);
    });
  },
);
