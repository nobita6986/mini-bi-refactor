/**
 * Migration #352: CRM Assignable Telesale Role + Auto-Dispatch + Standard Rule-Based Pool Cleanup
 * Real PostgreSQL 18 Integration Suite.
 *
 * Pure ESM (`node --test`). Covers:
 *   1. Strict Opt-in Telesale & RBAC:
 *      - With 0 active Telesale, `crm__internal_pick_weighted_agent(null)` returns NULL (never NVTD/QLDA).
 *      - `CRM_MANAGER` & `CRM_ADMIN` can enable `is_telesale = true` on any active internal employee
 *        (even without `CRM_AGENT`), immediately granting `can_access = true`, `can_operate_leads = true`,
 *        `is_telesale = true` while keeping `can_manage_crm = false` and `can_admin_crm = false`.
 *      - Weighted dispatch respects `allocation_weight` and `max_open_assigned`.
 *      - Rejects Partner / Worker / disabled targets (`PT400 CRM_TARGET_USER_INVALID`), rejects
 *        `CRM_BOD_VIEWER` toggling `is_telesale` (`PT403`), allows `CRM_BOD_VIEWER` weight-only edits.
 *   2. Ads Auto-Dispatch (`auto_assign_ads_lead_to_telesale`):
 *      - `crm_ingest_external_lead_v1` (FACEBOOK/ZALO_OA/OTHER) auto-assigns to Telesale by weight.
 *      - `crm_ingest_webhook_event_v1` (ZALO_OA/FACEBOOK_PAGE INBOUND_CUSTOMER) auto-assigns cycle +
 *        conversation, returns `assigned_app_user_id`, and `crm_inbox_resolve_push_targets_internal_v1`
 *        resolves the Telesale push device (`can_quick_reply = true`).
 *      - Toggle OFF keeps new Ads & webhook chats in `QUEUED` / unassigned.
 *   3. Priority Expiry (`X1` HRP, `X2` Web, `X3` Vendor) + Offboarding Overflow -> Telesale:
 *      - Expired X1/X2/X3 cycles WITH active phone auto-flow to Telesale (excluding previous owner)
 *        via both `crm_reclaim_expired_priority_cycles_internal_v1` and `crm_assign_or_claim_cycles_v3(RECLAIM_EXPIRED)`.
 *      - Phone-less expired cycles NEVER auto-dispatch to Telesale.
 *      - Vendor offboarding hitting PM `daily_cap` or on 0-PM project with phone auto-flows to Telesale.
 *   4. `crm_cleanup_pool_by_standard_rules_v1`:
 *      - RBAC: only `can_manage_crm` allowed (`PT403` for Agent / Telesale / BoD).
 *      - Dry-run preview returns exact 5-bucket counts + `active_telesale_count` with 0 DB mutations.
 *      - Batched execution (`p_batch_limit = 3`, `has_more: true -> false`, idempotency replay):
 *        HRP -> original recruiter (X1), Vendor -> balanced 2+ PMs bypassing `daily_cap` (X3),
 *        Web -> project PM (X2), Ads / lost-recruiter HRP / reclaimed -> Telesale (excluding previous owner),
 *        No-phone -> Stop Care (`UNREACHABLE_OR_WRONG_NUMBER`, `do_not_contact = false`) & reopen proof!
 *   5. Backward compatibility of `crm_update_policy_settings_v1`/`v2` & `crm_upsert_dispatch_weight_v1`,
 *      plus zero `PGRST203` overloads.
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
  auth: "e5200000-0000-4000-8000-000000000001",
  app: "e5200000-0000-4000-8000-000000000002",
  email: "owner.tls352@hrpartner.vn",
  name: "Telesale 352 Owner",
};

let seq = 1;
const nextUuid = () => `e5210000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
const nextIdem = (prefix = "tls352") => `${prefix}_${String(seq++).padStart(6, "0")}_1234567890`;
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

async function connect(port, database = "postgres", appName = "crm_tls352_test") {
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
  createGroup: ["uuid", "uuid", "text", "text", "text", "uuid", "uuid", "text[]", "jsonb", "text", "uuid", "text"],
  assignGroup: ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
  createWorker: [
    "text", "text", "text", "text", "date", "text", "text", "text",
    "date", "text", "uuid", "uuid", "text", "uuid", "text",
  ],
  actorPair: ["uuid", "uuid"],
  listWeights: ["uuid", "uuid"],
  createPost: ["uuid", "uuid", "jsonb", "text"],
  upsertWeightV1: ["uuid", "uuid", "uuid", "numeric", "boolean", "integer", "text", "integer", "text"],
  upsertWeightV2: ["uuid", "uuid", "uuid", "numeric", "boolean", "integer", "text", "integer", "text", "boolean"],
  updatePolicyV1: [
    "uuid", "uuid", "integer",
    "integer", "integer", "integer", "integer", "integer", "integer",
    "text[]", "boolean", "text", "text",
    "boolean", "integer", "boolean", "integer", "boolean",
  ],
  updatePolicyV2: [
    "uuid", "uuid", "integer",
    "integer", "integer", "integer", "integer", "integer", "integer",
    "text[]", "boolean", "text", "text",
    "boolean", "integer", "boolean", "integer", "boolean",
    "boolean", "integer", "integer",
  ],
  updatePolicyV3: [
    "uuid", "uuid", "integer",
    "integer", "integer", "integer", "integer", "integer", "integer",
    "text[]", "boolean", "text", "text",
    "boolean", "integer", "boolean", "integer", "boolean",
    "boolean", "integer", "integer", "boolean",
  ],
  ingestExternal: [
    "text", "text", "text", "text", "text", "text", "uuid", "uuid",
    "text", "text", "integer", "text", "text", "jsonb",
  ],
  upsertChannel: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text",
    "text", "text", "text", "text", "timestamptz", "timestamptz", "text", "text", "boolean", "text",
  ],
  upsertChannelV2: [
    "uuid", "uuid", "uuid", "integer", "text", "text", "text",
    "text", "text", "text", "text", "timestamptz", "timestamptz", "text", "text", "boolean", "text",
    "uuid", "text", "uuid[]", "boolean", "text",
  ],
  listCyclesV5: [
    "uuid", "uuid", "text", "text", "text", "uuid", "text", "uuid", "uuid",
    "text", "boolean", "boolean", "boolean", "integer", "integer", "uuid[]",
    "text", "text", "text", "text", "integer", "boolean", "boolean", "text",
    "uuid", "uuid",
  ],
  analyticsSummary: ["uuid", "uuid", "date", "date", "text", "uuid", "text"],
  ingestWebhook: [
    "text", "text", "text", "text",
    "text", "text", "text", "jsonb", "text", "text", "text", "text", "text", "timestamptz",
  ],
  pushUpsert: ["text", "uuid", "text", "text", "text", "text", "text", "text"],
  resolvePush: ["uuid", "text", "uuid"],
  assignClaimV3: [
    "uuid", "uuid", "text", "uuid[]", "uuid", "integer", "text", "text",
    "text", "text", "text", "text", "uuid", "integer", "boolean", "text",
  ],
  reclaimInternal: ["integer"],
  cleanupStandard: [
    "uuid", "uuid", "boolean", "boolean", "boolean", "integer", "text",
    "text", "text", "text", "text", "uuid", "integer", "text",
  ],
};

describe("Migration #352: CRM Telesale Role, Auto-Dispatch & Standard Rule Pool Cleanup (Real PG18)", () => {
  let pgCtl;
  let tmpDir;
  let pgData;
  let pgLog;
  let port;
  let started = false;
  let db;

  let work30Ago;
  let off1Ago;
  let deptByKey = {};
  let teamId;
  let sysVendorTeamId;
  let recVendorId;
  let recHrpActiveId;
  let recHrpDisabledId;

  const actors = {};

  async function seedUser(slug, displayName, { deptKey = "RECRUITMENT", enabled = true } = {}) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const email = `${slug}@hrpartner.vn`;
    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [auth, email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, $4, true, 1)`,
      [app, auth, displayName, enabled],
    );
    const empCode = `TLS-${String(seq++).padStart(4, "0")}`;
    await db.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, status, version)
       values ($1::uuid, $2, $3, 'ACTIVE', 1)`,
      [personId, empCode, displayName],
    );
    await db.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, source_kind, reason)
       values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'ADMIN_MUTATION', 'Seed TLS352 person link')`,
      [app, personId],
    );
    const deptId = deptByKey[deptKey] ?? deptByKey.RECRUITMENT ?? deptByKey.MARKETING;
    if (deptId) {
      await db.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2026-01-01T00:00:00Z', 'Seed TLS352 dept membership')`,
        [personId, deptId],
      );
    }
    return { auth, app, email, displayName, personId };
  }

  async function createCrmGroup(code, name, roleCode, members = []) {
    const idem = nextUuid();
    const deptId = deptByKey.MARKETING ?? deptByKey.RECRUITMENT;
    const created = await rpcOn(
      db,
      "direct_entry_authz_create_group_admin",
      [
        OWNER.auth, OWNER.app, code, name, "CRM TLS352 test group",
        deptId, null, [], JSON.stringify([{ module_code: "crm", role_code: roleCode }]),
        "Create CRM TLS352 group", idem, sha256(`grp:${code}:${idem}`),
      ],
      CASTS.createGroup,
    );
    const groupId = created.group?.group_id ?? created.group_id;
    assert.ok(groupId);
    for (const member of members) {
      const { rows: [u] } = await db.query(
        "select version from public.direct_entry_app_users where app_user_id = $1::uuid",
        [member.app],
      );
      const aIdem = nextUuid();
      await rpcOn(
        db,
        "direct_entry_authz_assign_group_member_admin",
        [OWNER.auth, OWNER.app, member.app, groupId, u.version, "Assign TLS352 role", aIdem, sha256(`mem:${member.app}:${groupId}:${aIdem}`)],
        CASTS.assignGroup,
      );
    }
    return groupId;
  }

  async function seedHrpRecruiter(displayName, linkedActor) {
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
    await db.query(
      "insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values ($1::uuid, $2::uuid, true, '2020-01-01', true)",
      [linkedActor.app, recId],
    );
    return recId;
  }

  async function createWorkerProfile({ displayName, phone, cccd }) {
    const res = await rpcOn(
      db,
      "worker_identity_create_profile_guarded",
      ["VERIFIED", displayName, cccd, "CCCD_12", "1995-03-15", "MALE", phone, "Bắc Ninh", null, null, null, OWNER.app, "INTAKE_CREATE", null, null],
      CASTS.createWorker,
    );
    return { workerId: res.worker_id, workerCode: res.worker_code, cccd };
  }

  async function triggerOffboarding({
    projectId,
    displayName,
    phone = null,
    cccd,
    providerType = "vendor",
    recruiterId = recVendorId,
    leaveReason = "Hết thời vụ",
    offDate = off1Ago,
  }) {
    const wp = await createWorkerProfile({ displayName, phone, cccd });
    const candId = nextUuid();
    const subId = nextUuid();
    const entryId = nextUuid();
    const empCode = `hrp-2026-${String(352000 + seq++).padStart(6, "0")}`;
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
           $11, $12, null, 'TEMPORARY', $13::uuid,
           'CONFIRMED', now(), false
         )`,
        [
          entryId, subId, candId, OWNER.app, projectId,
          work30Ago, empCode, JSON.stringify(details), recruiterId,
          providerType === "vendor" ? sysVendorTeamId : teamId,
          providerType,
          providerType === "vendor" ? "tls_vnd" : null,
          wp.workerId,
        ],
      );
      await db.query(
        "update public.direct_entry_submissions set state = 'SUBMITTED', version = version + 1 where submission_id = $1::uuid",
        [subId],
      );
      let evVer = 1;
      for (const ev of [
        { status: "ON", effectiveDate: work30Ago },
        { status: "OFF", effectiveDate: offDate, leaveReason },
      ]) {
        const reasonId = nextUuid();
        await db.query(
          "insert into public.direct_entry_restricted_reasons (reason_id, actor_user_id, reason_text) values ($1::uuid, $2::uuid, $3)",
          [reasonId, OWNER.app, "TLS352 status event"],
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
            ev.status === "OFF" ? ev.effectiveDate : null,
            ev.status === "OFF" ? ev.leaveReason : null,
            evVer++,
            OWNER.app,
            reasonId,
          ],
        );
      }
      await db.query("commit");
    } catch (err) {
      await db.query("rollback").catch(() => {});
      throw err;
    }

    const { rows: [cycle] } = await db.query(
      `select c.care_cycle_id::text, c.contact_id::text, c.queue_state, c.stage,
              c.assigned_app_user_id::text, c.assigned_at, c.assignment_origin,
              c.priority_reclaim_due_at, c.offboarding_origin_kind,
              c.offboarding_last_project_id, c.archived_to_stop_care
         from public.crm_lead_sources ls
         join public.crm_care_cycles c on c.care_cycle_id = ls.care_cycle_id
        where ls.offboarding_entry_id = $1::uuid`,
      [entryId],
    );
    return { entryId, workerId: wp.workerId, cycle };
  }

  async function updatePolicyV3(actor, overrides = {}) {
    const cur = (await rpcOn(db, "crm_get_policy_and_presets_v1", [actor.auth, actor.app], CASTS.actorPair)).policy;
    return rpcOn(
      db,
      "crm_update_policy_settings_v3",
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
        overrides.reason ?? "TLS352 policy update",
        overrides.idempotency_key ?? nextIdem("polv3"),
        overrides.auto_assign_offboarding_to_recruiter ?? cur.auto_assign_offboarding_to_recruiter,
        overrides.recruiter_offboarding_priority_days ?? cur.recruiter_offboarding_priority_days,
        overrides.auto_assign_web_lead_to_pm ?? cur.auto_assign_web_lead_to_pm,
        overrides.web_lead_pm_priority_days ?? cur.web_lead_pm_priority_days,
        overrides.auto_weighted_dispatch_enabled ?? cur.auto_weighted_dispatch_enabled,
        "auto_assign_vendor_offboarding_to_pm" in overrides
          ? overrides.auto_assign_vendor_offboarding_to_pm
          : cur.auto_assign_vendor_offboarding_to_pm,
        "vendor_offboarding_pm_priority_days" in overrides
          ? overrides.vendor_offboarding_pm_priority_days
          : cur.vendor_offboarding_pm_priority_days,
        "vendor_offboarding_pm_daily_cap" in overrides
          ? overrides.vendor_offboarding_pm_daily_cap
          : cur.vendor_offboarding_pm_daily_cap,
        "auto_assign_ads_lead_to_telesale" in overrides
          ? overrides.auto_assign_ads_lead_to_telesale
          : cur.auto_assign_ads_lead_to_telesale,
      ],
      CASTS.updatePolicyV3,
    );
  }

  async function ingestWebPortalLead({ fullName, phone, projectId }) {
    const { rows: [row] } = await db.query(
      `select public.crm__internal_ingest_lead(
         p_source_channel => 'WEB_PORTAL',
         p_idempotency_source_key => $1,
         p_full_name => $2,
         p_phone => $3,
         p_desired_project_id => $4
       ) as res`,
      [`web_tls352:${nextIdem("web")}`, fullName, phone, projectId],
    );
    return row.res;
  }

  async function setTelesaleWeight(actor, target, { weight = 1, enabled = true, maxOpen = null, isTelesale = true }) {
    const { rows: [existing] } = await db.query(
      "select version from public.crm_agent_dispatch_weights where app_user_id = $1::uuid",
      [target.app],
    );
    return rpcOn(
      db,
      "crm_upsert_dispatch_weight_v2",
      [
        actor.auth,
        actor.app,
        target.app,
        weight,
        enabled,
        maxOpen,
        "TLS352 weight update",
        existing ? existing.version : null,
        nextIdem("wtv2"),
        isTelesale,
      ],
      CASTS.upsertWeightV2,
    );
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 binaries (initdb/pg_ctl) are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "crm-tls352-pg18-"));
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

    db = await connect(port, "postgres", "crm_tls352_setup");
    await db.query("create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;");
    await db.query(
      "create schema if not exists auth;" +
        " create table if not exists auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table if not exists auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const dbUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl: dbUrl, projectRef: "crmtls352pg18", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });
    assert.ok(applyRes.appliedCount >= 352, `expected >= 352 migrations, got ${applyRes.appliedCount}`);

    await db.query("insert into auth.users (id, email) values ($1::uuid, $2)", [OWNER.auth, OWNER.email]);
    await db.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [OWNER.app, OWNER.auth, OWNER.name],
    );
    await db.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason)
       select g.group_id, $1::uuid, 'ADMIN_ASSIGNMENT', 'Seed TLS352 owner'
         from public.authz_user_groups g where g.code = 'SYSTEM_ADMIN'`,
      [OWNER.app],
    );

    const { rows: [dRow] } = await db.query(
      `select (public.direct_entry_authorization_date() - 30)::text as d30,
              (public.direct_entry_authorization_date() - 1)::text as d1`,
    );
    work30Ago = dRow.d30;
    off1Ago = dRow.d1;

    const { rows: depts } = await db.query(
      "select department_id::text, system_key from public.organization_departments where system_key is not null",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    await db.query(
      `insert into public.direct_entry_projects (project_id, display_name, active)
       values ('PROJ_TLS_1PM', 'Dự án TLS 1 QLDA', true),
              ('PROJ_TLS_2PM', 'Dự án TLS 2 QLDA', true),
              ('PROJ_TLS_0PM', 'Dự án TLS 0 QLDA', true)`,
    );
    await db.query(
      `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
       values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true)
       on conflict (labor_type_key) do update set active = true`,
    );

    teamId = nextUuid();
    await db.query(
      "insert into public.teams (team_id, code, display_name, active) values ($1::uuid, 'TLS352_TEAM', 'Đội Tuyển Dụng TLS352', true)",
      [teamId],
    );
    const { rows: [svt] } = await db.query("select public.direct_entry_system_vendor_team_id()::text as team_id");
    sysVendorTeamId = svt.team_id;

    await db.query(
      "insert into public.vendors (vendor_id, display_name, active, version) values ('tls_vnd', 'NCC Vendor TLS 352', true, 1)",
    );
    recVendorId = nextUuid();
    await db.query(
      "insert into public.recruiters (recruiter_id, display_name, active) values ($1::uuid, 'CTV Vendor TLS 352', true)",
      [recVendorId],
    );
    await db.query(
      "insert into public.recruiter_provider_memberships (recruiter_id, provider_type, vendor_id, valid_from, is_current) values ($1::uuid, 'vendor', 'tls_vnd', '2020-01-01', true)",
      [recVendorId],
    );

    // Internal actors
    actors.admin = await seedUser("tls.adm", "Quản Trị CRM 352", { deptKey: "MARKETING" });
    actors.manager = await seedUser("tls.mgr", "Quản Lý CRM 352", { deptKey: "MARKETING" });
    actors.bod = await seedUser("tls.bod", "Ban Giám Đốc 352", { deptKey: "MARKETING" });
    actors.agentOnly = await seedUser("tls.agent", "NVTD Không Telesale", { deptKey: "RECRUITMENT" });
    actors.hrpRec = await seedUser("tls.hrprec", "NVTD Gốc Hoạt Động", { deptKey: "RECRUITMENT" });
    actors.hrpDisabled = await seedUser("tls.hrpoff", "NVTD Gốc Đã Nghỉ", { deptKey: "RECRUITMENT", enabled: false });
    actors.pmSingle = await seedUser("tls.pm1", "QLDA Một 352");
    actors.pmMultiA = await seedUser("tls.pma", "QLDA Nhóm A 352");
    actors.pmMultiB = await seedUser("tls.pmb", "QLDA Nhóm B 352");

    // Non-CRM internal employees (NO CRM_AGENT role!) — will be promoted to Telesale
    actors.plainStaffA = await seedUser("tls.plain.a", "Nhân Viên Nội Bộ A", { deptKey: "RECRUITMENT" });
    actors.plainStaffB = await seedUser("tls.plain.b", "Nhân Viên Nội Bộ B", { deptKey: "RECRUITMENT" });

    // External accounts (MUST be rejected for Telesale!)
    actors.partner = await seedUser("tls.partner", "Đối Tác Vendor 352");
    await db.query(
      `update public.partner_accounts
          set app_user_id = $1::uuid,
              username = 'partner.tls352',
              account_state = 'ACTIVE',
              activated_at = now(),
              must_change_password = false
        where vendor_id = 'tls_vnd'`,
      [actors.partner.app],
    );
    actors.workerUser = await seedUser("tls.worker", "Tài Khoản Công Nhân 352");
    await db.query(
      `insert into public.worker_accounts (
         cccd_normalized, cccd_last4, internal_login_code, app_user_id,
         display_name, account_state, activated_at
       ) values (
         '001095003520', '3520', 'nld_00000000000000000000000000000352', $1::uuid,
         'Công Nhân Portal 352', 'ACTIVE', now()
       )`,
      [actors.workerUser.app],
    );

    await createCrmGroup("TLS352_AGENT", "TLS352 Agents", "CRM_AGENT", [
      actors.agentOnly, actors.hrpRec, actors.pmSingle, actors.pmMultiA, actors.pmMultiB,
    ]);
    await createCrmGroup("TLS352_MGR", "TLS352 Managers", "CRM_MANAGER", [actors.manager]);
    await createCrmGroup("TLS352_ADM", "TLS352 Admins", "CRM_ADMIN", [actors.admin]);
    await createCrmGroup("TLS352_BOD", "TLS352 BOD", "CRM_BOD_VIEWER", [actors.bod]);

    recHrpActiveId = await seedHrpRecruiter("NVTD Gốc Hoạt Động", actors.hrpRec);
    recHrpDisabledId = await seedHrpRecruiter("NVTD Gốc Đã Nghỉ", actors.hrpDisabled);
    const recPm1 = await seedHrpRecruiter("QLDA Một 352", actors.pmSingle);
    const recPmA = await seedHrpRecruiter("QLDA Nhóm A 352", actors.pmMultiA);
    const recPmB = await seedHrpRecruiter("QLDA Nhóm B 352", actors.pmMultiB);

    await db.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PROJ_TLS_1PM', $1::uuid, '2026-01-01', true),
              ('PROJ_TLS_2PM', $2::uuid, '2026-01-01', true),
              ('PROJ_TLS_2PM', $3::uuid, '2026-01-01', true)`,
      [recPm1, recPmA, recPmB],
    );

    // Create Zalo OA + Facebook Page channel accounts for Scenario 2
    await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app,
        null, null, "ZALO_OA", "oa_tls_352", "HRPartner OA TLS352",
        "zalo_app_352", null, null, null, null, null, null, null, true, nextIdem("ch_oa"),
      ],
      CASTS.upsertChannel,
    );
    await rpcOn(
      db,
      "crm_upsert_channel_account_v1",
      [
        actors.admin.auth, actors.admin.app,
        null, null, "FACEBOOK_PAGE", "fb_tls_352", "HRPartner Fanpage TLS352",
        "fb_app_352", null, null, null, null, null, null, null, true, nextIdem("ch_fb"),
      ],
      CASTS.upsertChannel,
    );
  });

  after(async () => {
    if (db) await db.end().catch(() => {});
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { windowsHide: true, stdio: "ignore" });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Enforces strict opt-in Telesale, RBAC boundaries, external/disabled rejection, and weighted + max_open_assigned dispatch", async () => {
    // 1A. With 0 Telesale active, picker returns NULL (NEVER assigns NVTD/QLDA!)
    const { rows: [pickEmpty] } = await db.query(
      "select public.crm__internal_pick_weighted_agent(null, null, '{}'::jsonb)::text as picked",
    );
    assert.equal(pickEmpty.picked, null, "Picker must return NULL when no active Telesale exists");

    // 1B. Plain internal employee initially has NO CRM access
    const accessBefore = await rpcOn(db, "crm_resolve_actor_access", [actors.plainStaffA.auth, actors.plainStaffA.app], CASTS.actorPair);
    assert.equal(accessBefore.can_access, false);
    assert.equal(accessBefore.can_operate_leads, false);
    assert.equal(accessBefore.is_telesale, false);

    // 1C. crm_list_dispatch_weights_v1 returns all active internal staff, excludes partner/worker/disabled
    const mgrList = await rpcOn(db, "crm_list_dispatch_weights_v1", [actors.manager.auth, actors.manager.app], CASTS.listWeights);
    assert.equal(mgrList.can_edit_weights, true, "CRM_MANAGER must have can_edit_weights = true");
    assert.equal(mgrList.can_manage_telesale, true, "CRM_MANAGER must have can_manage_telesale = true");
    assert.equal(mgrList.active_telesale_count, 0);
    const listedIds = new Set(mgrList.items.map((i) => i.app_user_id));
    assert.ok(listedIds.has(actors.plainStaffA.app), "plainStaffA must be listed for Telesale assignment");
    assert.ok(listedIds.has(actors.plainStaffB.app), "plainStaffB must be listed for Telesale assignment");
    assert.ok(!listedIds.has(actors.partner.app), "Partner account must NEVER appear in dispatch weights list");
    assert.ok(!listedIds.has(actors.workerUser.app), "Worker portal account must NEVER appear in dispatch weights list");
    assert.ok(!listedIds.has(actors.hrpDisabled.app), "Disabled user must NEVER appear in dispatch weights list");

    const bodList = await rpcOn(db, "crm_list_dispatch_weights_v1", [actors.bod.auth, actors.bod.app], CASTS.listWeights);
    assert.equal(bodList.can_edit_weights, true);
    assert.equal(bodList.can_manage_telesale, false, "CRM_BOD_VIEWER must NOT have can_manage_telesale");
    const bodIdsBefore = new Set(bodList.items.map((i) => i.app_user_id));
    assert.ok(!bodIdsBefore.has(actors.plainStaffA.app), "CRM_BOD_VIEWER must NOT see non-CRM non-Telesale staff (prevents PT400 on save)");
    assert.ok(!bodIdsBefore.has(actors.plainStaffB.app), "CRM_BOD_VIEWER must NOT see non-CRM non-Telesale staff");
    assert.ok(bodIdsBefore.has(actors.agentOnly.app), "CRM_BOD_VIEWER must still see base CRM staff");

    // 1D. Negative validations: external & disabled accounts rejected; BoD cannot toggle is_telesale; Agent denied
    for (const badTarget of [actors.partner, actors.workerUser, actors.hrpDisabled]) {
      await expectRpcError(
        db,
        "crm_upsert_dispatch_weight_v2",
        [actors.manager.auth, actors.manager.app, badTarget.app, 1, true, null, "bad target", null, nextIdem("bad_t"), true],
        CASTS.upsertWeightV2,
        "PT400",
        /CRM_TARGET_USER_INVALID/,
      );
    }
    await expectRpcError(
      db,
      "crm_upsert_dispatch_weight_v2",
      [actors.bod.auth, actors.bod.app, actors.plainStaffA.app, 1, true, null, "bod toggle", null, nextIdem("bod_forb"), true],
      CASTS.upsertWeightV2,
      "PT403",
      /CRM_FORBIDDEN/,
    );
    await expectRpcError(
      db,
      "crm_upsert_dispatch_weight_v2",
      [actors.agentOnly.auth, actors.agentOnly.app, actors.plainStaffA.app, 1, true, null, "agent forb", null, nextIdem("ag_forb"), true],
      CASTS.upsertWeightV2,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // 1E. CRM_MANAGER activates plainStaffA (weight=2) first -> verify BoD now sees plainStaffA but STILL NOT plainStaffB
    const upA = await setTelesaleWeight(actors.manager, actors.plainStaffA, {
      weight: 2,
      enabled: true,
      maxOpen: null,
      isTelesale: true,
    });
    assert.equal(upA.weight.is_telesale, true);
    assert.equal(Number(upA.weight.allocation_weight), 2);

    const bodListAfterA = await rpcOn(db, "crm_list_dispatch_weights_v1", [actors.bod.auth, actors.bod.app], CASTS.listWeights);
    const bodIdsAfterA = new Set(bodListAfterA.items.map((i) => i.app_user_id));
    assert.ok(bodIdsAfterA.has(actors.plainStaffA.app), "CRM_BOD_VIEWER must see plainStaffA once enabled as Telesale");
    assert.ok(!bodIdsAfterA.has(actors.plainStaffB.app), "CRM_BOD_VIEWER must still exclude non-CRM plainStaffB");

    // CRM_ADMIN activates plainStaffB (weight=1, max_open_assigned=2)
    const upB = await setTelesaleWeight(actors.admin, actors.plainStaffB, {
      weight: 1,
      enabled: true,
      maxOpen: 2,
      isTelesale: true,
    });
    assert.equal(upB.weight.is_telesale, true);
    assert.equal(upB.weight.max_open_assigned, 2);

    // 1F. CRM_BOD_VIEWER can still edit allocation_weight (passing p_is_telesale = null) without touching is_telesale
    const bodEdit = await rpcOn(
      db,
      "crm_upsert_dispatch_weight_v2",
      [actors.bod.auth, actors.bod.app, actors.plainStaffA.app, 3, true, null, "BoD weight boost", upA.weight.version, nextIdem("bod_ok"), null],
      CASTS.upsertWeightV2,
    );
    assert.equal(Number(bodEdit.weight.allocation_weight), 3);
    assert.equal(bodEdit.weight.is_telesale, true, "BoD edit must preserve is_telesale = true");

    // Reset plainStaffA weight back to 2 for deterministic 2:1 ratio checks
    await setTelesaleWeight(actors.manager, actors.plainStaffA, {
      weight: 2,
      enabled: true,
      maxOpen: null,
      isTelesale: true,
    });

    // 1G. plainStaffA immediately gains operational CRM access ONLY (zero admin/manager privileges)
    const accessAfter = await rpcOn(db, "crm_resolve_actor_access", [actors.plainStaffA.auth, actors.plainStaffA.app], CASTS.actorPair);
    assert.equal(accessAfter.can_access, true);
    assert.equal(accessAfter.can_operate_leads, true);
    assert.equal(accessAfter.is_telesale, true);
    assert.equal(accessAfter.can_manage_crm, false);
    assert.equal(accessAfter.can_admin_crm, false);
    assert.equal(accessAfter.can_view_bod_analytics, false);

    // Catalogs crm_assignees: plainStaffA (non-manager) gets [], manager sees plainStaffA with is_telesale = true
    const catSelf = await rpcOn(db, "crm_get_reference_catalogs_v1", [actors.plainStaffA.auth, actors.plainStaffA.app], CASTS.actorPair);
    assert.deepEqual(catSelf.crm_assignees, [], "Non-manager Telesale must not receive manager crm_assignees list");
    const catalogs = await rpcOn(db, "crm_get_reference_catalogs_v1", [actors.manager.auth, actors.manager.app], CASTS.actorPair);
    const catPlainA = catalogs.crm_assignees.find((a) => a.app_user_id === actors.plainStaffA.app);
    assert.ok(catPlainA, "Telesale user must appear in manager crm_assignees catalog");
    assert.equal(catPlainA.is_telesale, true);

    // 1H. Weighted distribution respects weight ratio (2:1) AND max_open_assigned (cap=2 on plainStaffB)
    // Temporarily disable Ads auto-assign so we seed 6 QUEUED leads and batch-dispatch them via AUTO_DISPATCH_WEIGHTED
    await updatePolicyV3(actors.admin, { auto_assign_ads_lead_to_telesale: false });
    const seededIds = [];
    for (let i = 1; i <= 6; i++) {
      const ing = await rpcOn(
        db,
        "crm_ingest_external_lead_v1",
        [
          nextIdem(`q_wt_${i}`), "FACEBOOK", `Lead Weighted ${i}`, `098100010${i}`,
          null, null, null, null, null, null, null, null, null, "{}",
        ],
        CASTS.ingestExternal,
      );
      assert.equal(ing.queue_state, "QUEUED");
      seededIds.push(ing.care_cycle_id);
    }

    const dispRes = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED",
        seededIds, null, 20, "Test weighted Telesale cap", nextIdem("disp_wt"),
        "ALL", null, null, null, null, null, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(dispRes.affected_count, 6);

    const { rows: wtDist } = await db.query(
      `select assigned_app_user_id::text as uid, count(*)::int as cnt
         from public.crm_care_cycles
        where care_cycle_id = any($1::uuid[])
        group by assigned_app_user_id`,
      [seededIds],
    );
    const countsByUid = Object.fromEntries(wtDist.map((r) => [r.uid, r.cnt]));
    assert.equal(Object.keys(countsByUid).every((u) => u === actors.plainStaffA.app || u === actors.plainStaffB.app), true, "ONLY active Telesales may receive weighted dispatch");
    assert.equal(countsByUid[actors.plainStaffA.app], 4, "plainStaffA (weight 2) must receive 4 of 6");
    assert.equal(countsByUid[actors.plainStaffB.app], 2, "plainStaffB (weight 1, cap 2) must receive 2 of 6");

    // 7th lead MUST go to plainStaffA because plainStaffB is at max_open_assigned = 2!
    const { rows: [pickAtCap] } = await db.query(
      "select public.crm__internal_pick_weighted_agent(null, null, '{}'::jsonb)::text as picked",
    );
    assert.equal(pickAtCap.picked, actors.plainStaffA.app, "plainStaffB at cap=2 must be skipped");

    // Clean up open counts by closing those 6 test cycles so subsequent tests start clean
    await db.query(
      "update public.crm_care_cycles set queue_state = 'CLOSED', stage = 'CLOSED_NO_CONVERT', closed_at = now() where care_cycle_id = any($1::uuid[])",
      [seededIds],
    );
    await setTelesaleWeight(actors.admin, actors.plainStaffB, {
      weight: 1,
      enabled: true,
      maxOpen: null,
      isTelesale: true,
    });
  });

  it("2. Auto-dispatches new Ads leads (n8n + Zalo OA/FB inbound webhook) to Telesale & resolves push targets", async () => {
    // Re-enable auto_assign_ads_lead_to_telesale = true
    await updatePolicyV3(actors.admin, { auto_assign_ads_lead_to_telesale: true });

    // Register FCM push devices for both Telesales
    for (const [idx, actor] of [actors.plainStaffA, actors.plainStaffB].entries()) {
      await rpcOn(
        db,
        "push_device_upsert_v1",
        [actor.auth, actor.app, "android_fcm", `dev-tls-${idx}`, `fcm_token_telesale_352_${idx}_${"x".repeat(30)}`, "production", "vn.hrpartner.bi", "1.0.1"],
        CASTS.pushUpsert,
      );
    }

    // 2A. n8n external Ads lead (FACEBOOK, ZALO_OA, OTHER) -> immediately ASSIGNED to Telesale
    const extLeads = [];
    for (const [idx, ch] of ["FACEBOOK", "ZALO_OA", "OTHER"].entries()) {
      const ing = await rpcOn(
        db,
        "crm_ingest_external_lead_v1",
        [
          nextIdem(`ads_ext_${ch}`), ch, `Khách Ads ${ch}`, `098200020${idx}`,
          null, null, null, null, null, null, null, null, null, "{}",
        ],
        CASTS.ingestExternal,
      );
      assert.equal(ing.queue_state, "ASSIGNED", `Channel ${ch} must auto-assign to Telesale`);
      assert.ok(
        ing.assigned_app_user_id === actors.plainStaffA.app ||
          ing.assigned_app_user_id === actors.plainStaffB.app,
        `Channel ${ch} assignee must be active Telesale`,
      );
      const { rows: [cRow] } = await db.query(
        "select assignment_origin from public.crm_care_cycles where care_cycle_id = $1::uuid",
        [ing.care_cycle_id],
      );
      assert.equal(cRow.assignment_origin, "WEIGHTED_AUTO_DISPATCH");
      extLeads.push(ing.care_cycle_id);
    }

    // 2A-bis. ATTACHED_TO_QUEUED_CYCLE: existing contact already QUEUED submits new Ads form -> auto-assigns to Telesale!
    //         Meanwhile an already ASSIGNED cycle is NOT stolen on duplicate Ads form.
    await updatePolicyV3(actors.admin, { auto_assign_ads_lead_to_telesale: false });
    const queuedFirst = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("ads_q_first"), "FACEBOOK", "Khách Đang Queued", "0982000291",
        null, null, null, null, null, null, null, null, null, "{}",
      ],
      CASTS.ingestExternal,
    );
    assert.equal(queuedFirst.queue_state, "QUEUED");
    extLeads.push(queuedFirst.care_cycle_id);

    await updatePolicyV3(actors.admin, { auto_assign_ads_lead_to_telesale: true });
    const attachedQueued = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("ads_q_reapply"), "ZALO_OA", "Khách Đang Queued", "0982000291",
        null, null, null, null, null, null, null, null, null, "{}",
      ],
      CASTS.ingestExternal,
    );
    assert.equal(attachedQueued.dedup_outcome, "ATTACHED_TO_QUEUED_CYCLE");
    assert.equal(attachedQueued.care_cycle_id, queuedFirst.care_cycle_id);
    assert.equal(attachedQueued.queue_state, "ASSIGNED", "ATTACHED_TO_QUEUED_CYCLE must auto-dispatch to Telesale");
    assert.ok(
      attachedQueued.assigned_app_user_id === actors.plainStaffA.app ||
        attachedQueued.assigned_app_user_id === actors.plainStaffB.app,
    );

    // Duplicate Ads form for an ALREADY ASSIGNED cycle must keep original assignee untouched
    const existingOwner = attachedQueued.assigned_app_user_id;
    const dupAssigned = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("ads_a_dup"), "FACEBOOK", "Khách Đang Queued", "0982000291",
        null, null, null, null, null, null, null, null, null, "{}",
      ],
      CASTS.ingestExternal,
    );
    assert.equal(dupAssigned.care_cycle_id, queuedFirst.care_cycle_id);
    assert.equal(dupAssigned.queue_state, "ASSIGNED");
    const { rows: [dupCycleDb] } = await db.query(
      "select assigned_app_user_id::text from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [queuedFirst.care_cycle_id],
    );
    assert.equal(dupCycleDb.assigned_app_user_id, existingOwner, "Protected ASSIGNED cycle must not be stolen");

    // 2B. Zalo OA & Facebook Page inbound customer webhooks:
    //     - Phone-less inbound chat MUST stay strictly in Omnichannel Inbox (care_cycle_id = null, unassigned).
    //     - Follow-up message WITH phone MUST create a care_cycle with channel/branch provenance,
    //       auto-assign to active Telesale, and resolve push target strictly to that Telesale.
    for (const [chKind, extAcc, extUser, midNoPhone, midPhone, candPhone] of [
      ["ZALO_OA", "oa_tls_352", "zalo_cand_352", "mid_oa_352_0", "mid_oa_352_1", "0982000352"],
      ["FACEBOOK_PAGE", "fb_tls_352", "fb_cand_352", "mid_fb_352_0", "mid_fb_352_1", "0982000353"],
    ]) {
      const whNoPhone = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          chKind, extAcc, extUser, "INBOUND_CUSTOMER",
          "TEXT", midNoPhone, "Em muốn xin việc ạ", "{}", `Ứng viên ${chKind}`, null, null, null, null, new Date().toISOString(),
        ],
        CASTS.ingestWebhook,
      );
      assert.equal(whNoPhone.has_phone, false, `${chKind} phone-less webhook must report has_phone=false`);
      assert.equal(whNoPhone.care_cycle_id, null, `${chKind} phone-less webhook must stay inbox-only (no care_cycle)`);
      assert.equal(whNoPhone.assigned_app_user_id, null, `${chKind} phone-less webhook must NOT auto-dispatch`);

      const { rows: [convNoPhone] } = await db.query(
        "select care_cycle_id::text, has_phone from public.crm_conversations where conversation_id = $1::uuid",
        [whNoPhone.conversation_id],
      );
      assert.equal(convNoPhone.care_cycle_id, null);
      assert.equal(convNoPhone.has_phone, false);

      const wh = await rpcOn(
        db,
        "crm_ingest_webhook_event_v1",
        [
          chKind, extAcc, extUser, "INBOUND_CUSTOMER",
          "TEXT", midPhone, `SĐT em là ${candPhone}`, "{}", `Ứng viên ${chKind}`, null, candPhone, null, null, new Date().toISOString(),
        ],
        CASTS.ingestWebhook,
      );
      assert.equal(wh.has_phone, true);
      assert.ok(wh.care_cycle_id, `${chKind} webhook with phone must create care_cycle`);
      assert.ok(wh.assigned_app_user_id, `${chKind} webhook with phone must return assigned_app_user_id`);
      assert.ok(
        wh.assigned_app_user_id === actors.plainStaffA.app ||
          wh.assigned_app_user_id === actors.plainStaffB.app,
        `${chKind} webhook assignee must be active Telesale`,
      );

      // Verify cycle & conversation linkage + channel provenance
      const { rows: [convCheck] } = await db.query(
        `select cv.care_cycle_id::text, c.queue_state, c.assigned_app_user_id::text,
                c.assignment_origin, c.source_channel_account_id::text, ca.channel_account_id::text as expected_ca_id
           from public.crm_conversations cv
           join public.crm_channel_accounts ca on ca.channel_account_id = cv.channel_account_id
           join public.crm_care_cycles c on c.care_cycle_id = cv.care_cycle_id
          where cv.conversation_id = $1::uuid`,
        [wh.conversation_id],
      );
      assert.equal(convCheck.queue_state, "ASSIGNED");
      assert.equal(convCheck.assigned_app_user_id, wh.assigned_app_user_id);
      assert.equal(convCheck.assignment_origin, "WEIGHTED_AUTO_DISPATCH");
      assert.equal(convCheck.source_channel_account_id, convCheck.expected_ca_id);

      // Verify push target resolution finds ONLY that assigned Telesale!
      const pushRes = await rpcOn(
        db,
        "crm_inbox_resolve_push_targets_internal_v1",
        [wh.conversation_id, "crm_inbox_message", null],
        CASTS.resolvePush,
      );
      assert.equal(pushRes.found, true);
      assert.equal(pushRes.targets.length, 1);
      assert.equal(pushRes.targets[0].app_user_id, wh.assigned_app_user_id);
      assert.equal(pushRes.targets[0].can_quick_reply, true);

      extLeads.push(wh.care_cycle_id);
    }

    // 2B-branch. Cross-branch isolation: a branch-scoped channel whose branch has 0 Telesales MUST stay QUEUED
    //            with source_branch_id populated (never leak to another branch's Telesale).
    const emptyBranchId = nextUuid();
    await db.query(
      `insert into public.attendance_branches (
         branch_id, branch_code, display_name, latitude, longitude, active,
         branch_kind, lifecycle_status, created_by_user_id, updated_by_user_id
       ) values ($1::uuid, 'BR_TLS_EMPTY_352', 'CN Trống 352', 21.0, 105.8, true, 'BRANCH', 'ACTIVE', $2::uuid, $2::uuid)`,
      [emptyBranchId, OWNER.app],
    );
    const emptyBranchFbId = nextUuid();
    await db.query(
      `insert into public.crm_channel_accounts (
         channel_account_id, channel_kind, external_account_id, display_name, app_id,
         branch_id, routing_mode, route_by_project_branch, active
       ) values ($1::uuid, 'FACEBOOK_PAGE', 'fb_empty_br_352', 'Page CN Trống', 'fb_empty_app_352', $2::uuid, 'BRANCH_WEIGHTED_POOL', false, true)`,
      [emptyBranchFbId, emptyBranchId],
    );
    const whIsolated = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "FACEBOOK_PAGE", "fb_empty_br_352", "fb_cand_empty_br_352", "INBOUND_CUSTOMER",
        "TEXT", "mid_fb_empty_br_352", "Số em 0982000399", "{}", "Ứng viên CN Trống", null, "0982000399", null, null, new Date().toISOString(),
      ],
      CASTS.ingestWebhook,
    );
    assert.ok(whIsolated.care_cycle_id);
    assert.equal(whIsolated.assigned_app_user_id, null, "Branch with 0 Telesales must NEVER leak across branches");
    const { rows: [isoCycle] } = await db.query(
      `select queue_state, source_branch_id::text, source_channel_account_id::text
         from public.crm_care_cycles where care_cycle_id = $1::uuid`,
      [whIsolated.care_cycle_id],
    );
    assert.equal(isoCycle.queue_state, "QUEUED");
    assert.equal(isoCycle.source_branch_id, emptyBranchId);
    assert.equal(isoCycle.source_channel_account_id, emptyBranchFbId);
    extLeads.push(whIsolated.care_cycle_id);

    // 2C. Toggle auto_assign_ads_lead_to_telesale = false -> new webhook chat WITH phone stays QUEUED unassigned
    await updatePolicyV3(actors.admin, { auto_assign_ads_lead_to_telesale: false });
    const whOff = await rpcOn(
      db,
      "crm_ingest_webhook_event_v1",
      [
        "ZALO_OA", "oa_tls_352", "zalo_cand_352_off", "INBOUND_CUSTOMER",
        "TEXT", "mid_oa_352_off", "Xin chào 0982000354", "{}", "Ứng viên Tắt Ads", null, "0982000354", null, null, new Date().toISOString(),
      ],
      CASTS.ingestWebhook,
    );
    assert.ok(whOff.care_cycle_id);
    assert.equal(whOff.assigned_app_user_id, null);
    extLeads.push(whOff.care_cycle_id);

    // Clean up Scenario 2 cycles
    await db.query(
      "update public.crm_care_cycles set queue_state = 'CLOSED', stage = 'CLOSED_NO_CONVERT', closed_at = now() where care_cycle_id = any($1::uuid[])",
      [extLeads],
    );
  });

  it("3. Auto-flows expired X1 (HRP) & X2 (Web) to Telesale; isolates ALL VENDOR offboarding (overflow, 0-PM, expired X3, proactive manual batch ASSIGN) to Kho Vendor", async () => {
    await updatePolicyV3(actors.admin, {
      auto_assign_offboarding_to_recruiter: true,
      auto_assign_web_lead_to_pm: true,
      auto_assign_vendor_offboarding_to_pm: true,
      vendor_offboarding_pm_daily_cap: 1,
      auto_weighted_dispatch_enabled: true,
      auto_assign_ads_lead_to_telesale: false,
    });

    // 3A. Offboarding overflow:
    //  - 1st Vendor OFF on PROJ_TLS_1PM (cap=1, opt-in enabled) -> assigned to PM (PRIORITY_OFFBOARDING_VENDOR_PM)
    const vnd1 = await triggerOffboarding({
      projectId: "PROJ_TLS_1PM",
      displayName: "Vendor Cap 1",
      phone: "0983000301",
      cccd: "001095003521",
    });
    assert.equal(vnd1.cycle.queue_state, "ASSIGNED");
    assert.equal(vnd1.cycle.assigned_app_user_id, actors.pmSingle.app);
    assert.equal(vnd1.cycle.assignment_origin, "PRIORITY_OFFBOARDING_VENDOR_PM");

    //  - 2nd Vendor OFF on PROJ_TLS_1PM same day (PM hits daily_cap=1) -> MUST stay QUEUED in Kho Vendor (NEVER Telesale)!
    const vnd2 = await triggerOffboarding({
      projectId: "PROJ_TLS_1PM",
      displayName: "Vendor Overflow Kho Vendor",
      phone: "0983000302",
      cccd: "001095003522",
    });
    assert.equal(vnd2.cycle.queue_state, "QUEUED", "Vendor overflow past daily_cap must stay QUEUED in Kho Vendor");
    assert.equal(vnd2.cycle.assigned_app_user_id, null);

    //  - Vendor OFF on 0-PM project WITH phone -> MUST stay QUEUED in Kho Vendor (NEVER Telesale)!
    const vnd0Pm = await triggerOffboarding({
      projectId: "PROJ_TLS_0PM",
      displayName: "Vendor 0PM Kho Vendor",
      phone: "0983000303",
      cccd: "001095003523",
    });
    assert.equal(vnd0Pm.cycle.queue_state, "QUEUED");
    assert.equal(vnd0Pm.cycle.assigned_app_user_id, null);

    //  - AUTO_DISPATCH_WEIGHTED must NEVER touch VENDOR cycles even with pool_bucket='ALL'
    const autoDispRes = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "AUTO_DISPATCH_WEIGHTED",
        null, null, 20, "Check vendor isolation", nextIdem("auto_iso_vnd"),
        "ALL", null, null, null, null, null, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(autoDispRes.dispatched_count, 0, "AUTO_DISPATCH_WEIGHTED must never dispatch VENDOR cycles");

    //  - Filter-aware proactive manual batch ASSIGN on VENDOR_OFFBOARDING assigns matching Kho Vendor cycles to chosen agent!
    const vndBatchRes = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN",
        null, actors.plainStaffA.app, 1, "Cấp phát chủ động Kho Vendor", nextIdem("vnd_batch_asg"),
        "VENDOR_OFFBOARDING", null, "VENDOR", "PROJ_TLS_0PM", null, null, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(vndBatchRes.affected_count, 1);
    assert.deepEqual(vndBatchRes.affected_cycle_ids, [vnd0Pm.cycle.care_cycle_id]);
    const { rows: [vnd0PmAfter] } = await db.query(
      "select queue_state, assigned_app_user_id::text, assignment_origin from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [vnd0Pm.cycle.care_cycle_id],
    );
    assert.equal(vnd0PmAfter.queue_state, "ASSIGNED");
    assert.equal(vnd0PmAfter.assigned_app_user_id, actors.plainStaffA.app);
    assert.equal(vnd0PmAfter.assignment_origin, "MANUAL_ASSIGN");

    //  - Vendor OFF on 0-PM project WITHOUT phone -> Option A: MUST NOT enter CRM / Kho Lead chung!
    const vndNoPhone = await triggerOffboarding({
      projectId: "PROJ_TLS_0PM",
      displayName: "Vendor NoPhone Stays Queued",
      phone: null,
      cccd: "001095003524",
    });
    assert.equal(vndNoPhone.cycle ?? null, null, "Option A: phone-less offboarding must NOT create CRM care_cycle");

    // 3B. Seed expired X1 (HRP), X2 (Web), X3 (Vendor with phone), X3 (Vendor manual reclaim), and X1 (HRP no phone)
    const hrpExp = await triggerOffboarding({
      projectId: "PROJ_TLS_1PM",
      displayName: "HRP Expired X1",
      phone: "0983000305",
      cccd: "001095003525",
      providerType: "hrp",
      recruiterId: recHrpActiveId,
    });
    assert.equal(hrpExp.cycle.assigned_app_user_id, actors.hrpRec.app);
    assert.equal(hrpExp.cycle.assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");

    const webExp = await ingestWebPortalLead({
      fullName: "Web Expired X2",
      phone: "0983000306",
      projectId: "PROJ_TLS_1PM",
    });
    await db.query(
      `update public.crm_care_cycles
          set queue_state = 'ASSIGNED',
              assigned_app_user_id = $2::uuid,
              assigned_at = now() - interval '4 days',
              assignment_origin = 'PRIORITY_WEB_PROJECT_PM',
              priority_reclaim_due_at = now() - interval '2 hours'
        where care_cycle_id = $1::uuid`,
      [webExp.care_cycle_id, actors.pmSingle.app],
    );

    // Also verify Option A rejects a phone-less HRP offboarding, then seed a legacy phone-less
    // priority-assigned cycle via SQL (removing phone) to confirm reclaim never pushes phone-less to Telesale.
    const hrpNoPhoneSkip = await triggerOffboarding({
      projectId: "PROJ_TLS_1PM",
      displayName: "HRP NoPhone Skipped",
      phone: null,
      cccd: "001095003529",
      providerType: "hrp",
      recruiterId: recHrpActiveId,
    });
    assert.equal(hrpNoPhoneSkip.cycle ?? null, null, "Option A: phone-less HRP offboarding must NOT create CRM care_cycle");

    const hrpNoPhone = await triggerOffboarding({
      projectId: "PROJ_TLS_1PM",
      displayName: "HRP NoPhone Expired",
      phone: "0983000398",
      cccd: "001095003526",
      providerType: "hrp",
      recruiterId: recHrpActiveId,
    });
    await db.query("delete from public.crm_contact_phones where contact_id = $1::uuid", [hrpNoPhone.cycle.contact_id]);
    // Force-assign it temporarily to simulate expired legacy priority without phone
    await db.query(
      `update public.crm_care_cycles
          set queue_state = 'ASSIGNED',
              assigned_app_user_id = $2::uuid,
              assignment_origin = 'PRIORITY_OFFBOARDING_RECRUITER',
              priority_reclaim_due_at = now() - interval '2 hours'
        where care_cycle_id = $1::uuid`,
      [hrpNoPhone.cycle.care_cycle_id, actors.hrpRec.app],
    );

    // Expire X1 (hrpExp), X2 (webExp), and X3 (vnd1)
    await db.query(
      `update public.crm_care_cycles
          set priority_reclaim_due_at = now() - interval '2 hours'
        where care_cycle_id = any($1::uuid[])`,
      [[hrpExp.cycle.care_cycle_id, webExp.care_cycle_id, vnd1.cycle.care_cycle_id]],
    );

    const reclaimRes = await rpcOn(db, "crm_reclaim_expired_priority_cycles_internal_v1", [200], CASTS.reclaimInternal);
    assert.equal(reclaimRes.reclaimed_count, 4);

    const { rows: afterReclaim } = await db.query(
      `select care_cycle_id::text, queue_state, assigned_app_user_id::text, assignment_origin, previous_assigned_app_user_id::text
         from public.crm_care_cycles
        where care_cycle_id = any($1::uuid[])`,
      [[hrpExp.cycle.care_cycle_id, webExp.care_cycle_id, vnd1.cycle.care_cycle_id, hrpNoPhone.cycle.care_cycle_id]],
    );
    const byId = Object.fromEntries(afterReclaim.map((r) => [r.care_cycle_id, r]));

    for (const [label, cid, prevOwner] of [
      ["X1 HRP", hrpExp.cycle.care_cycle_id, actors.hrpRec.app],
      ["X2 Web", webExp.care_cycle_id, actors.pmSingle.app],
    ]) {
      const r = byId[cid];
      assert.equal(r.queue_state, "ASSIGNED", `${label} with phone must auto-flow to Telesale after expiry`);
      assert.equal(r.assignment_origin, "WEIGHTED_AUTO_DISPATCH");
      assert.notEqual(r.assigned_app_user_id, prevOwner);
      assert.ok(
        r.assigned_app_user_id === actors.plainStaffA.app ||
          r.assigned_app_user_id === actors.plainStaffB.app,
        `${label} must land on active Telesale`,
      );
    }

    // Expired X3 Vendor MUST return to Kho Vendor (QUEUED), NEVER auto-flow to Telesale!
    assert.equal(byId[vnd1.cycle.care_cycle_id].queue_state, "QUEUED", "Expired X3 Vendor must return to Kho Vendor");
    assert.equal(byId[vnd1.cycle.care_cycle_id].assigned_app_user_id, null);

    // Phone-less expired cycle MUST remain QUEUED!
    assert.equal(byId[hrpNoPhone.cycle.care_cycle_id].queue_state, "QUEUED");
    assert.equal(byId[hrpNoPhone.cycle.care_cycle_id].assigned_app_user_id, null);

    // 3C. Also verify manual RECLAIM_EXPIRED branch in crm_assign_or_claim_cycles_v3 returns X3 Vendor to Kho Vendor (QUEUED)
    await db.query(
      `update public.crm_care_cycles
          set queue_state = 'ASSIGNED',
              assigned_app_user_id = $2::uuid,
              assignment_origin = 'PRIORITY_OFFBOARDING_VENDOR_PM',
              priority_reclaim_due_at = now() - interval '3 hours'
        where care_cycle_id = $1::uuid`,
      [vnd1.cycle.care_cycle_id, actors.pmSingle.app],
    );
    const manReclaim = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "RECLAIM_EXPIRED",
        null, null, null, "Manual reclaim X3", nextIdem("man_rec_x3"),
        "ALL", null, null, null, null, null, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.ok(manReclaim.affected_cycle_ids.includes(vnd1.cycle.care_cycle_id));
    const { rows: [vnd1AfterMan] } = await db.query(
      "select queue_state, assigned_app_user_id::text, assignment_origin from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [vnd1.cycle.care_cycle_id],
    );
    assert.equal(vnd1AfterMan.queue_state, "QUEUED", "Manual reclaim X3 Vendor must stay QUEUED in Kho Vendor");
    assert.equal(vnd1AfterMan.assigned_app_user_id, null);
    assert.equal(vnd1AfterMan.assignment_origin, null);

    // Clean up Scenario 3 cycles so Scenario 4 starts with an exact empty Common Pool
    await db.query(
      `update public.crm_care_cycles
          set queue_state = 'CLOSED', stage = 'CLOSED_NO_CONVERT', closed_at = now()
        where queue_state in ('QUEUED', 'ASSIGNED')`,
    );
  });

  it("4. Executes crm_cleanup_pool_by_standard_rules_v1 (RBAC, Dry-run, Batched 5-bucket routing, bypass daily_cap, Stop Care reopen proof)", async () => {
    // Turn off auto-assignment while seeding our exact 8-row legacy Common Pool
    await updatePolicyV3(actors.admin, {
      auto_assign_offboarding_to_recruiter: false,
      auto_assign_web_lead_to_pm: false,
      auto_assign_vendor_offboarding_to_pm: false,
      vendor_offboarding_pm_daily_cap: 1, // Cleanup MUST bypass daily_cap for 2 Vendor rows!
      auto_weighted_dispatch_enabled: false,
      auto_assign_ads_lead_to_telesale: false,
    });

    // 4A. RBAC checks: Agent, Telesale (plainStaffA), and BoD Viewer must be denied with PT403
    for (const denied of [actors.agentOnly, actors.plainStaffA, actors.bod]) {
      await expectRpcError(
        db,
        "crm_cleanup_pool_by_standard_rules_v1",
        [denied.auth, denied.app, true, true, true, 500, null, "ALL", null, null, null, null, null, null],
        CASTS.cleanupStandard,
        "PT403",
        /CRM_FORBIDDEN/,
      );
    }

    // 4B. Seed exact 8 QUEUED cycles across all 5 rule buckets:
    // (1) HRP offboarding with phone + active original recruiter -> actors.hrpRec (X1)
    const cHrp = await triggerOffboarding({
      projectId: "PROJ_TLS_1PM",
      displayName: "Pool HRP Active Rec",
      phone: "0984000401",
      cccd: "001095004501",
      providerType: "hrp",
      recruiterId: recHrpActiveId,
    });
    assert.equal(cHrp.cycle.queue_state, "QUEUED");

    // (2 & 3) 2 Vendor offboardings with phone on 2-PM project -> 1 to pmMultiA, 1 to pmMultiB (X3, bypasses daily_cap=1)
    const cVndA = await triggerOffboarding({
      projectId: "PROJ_TLS_2PM",
      displayName: "Pool Vendor 2PM A",
      phone: "0984000402",
      cccd: "001095004502",
    });
    const cVndB = await triggerOffboarding({
      projectId: "PROJ_TLS_2PM",
      displayName: "Pool Vendor 2PM B",
      phone: "0984000403",
      cccd: "001095004503",
    });

    // (4) Web lead with phone on 1-PM project -> actors.pmSingle (X2)
    const cWeb = await ingestWebPortalLead({
      fullName: "Pool Web 1PM",
      phone: "0984000404",
      projectId: "PROJ_TLS_1PM",
    });
    assert.equal(cWeb.queue_state, "QUEUED");

    // (5) Facebook Ads lead with phone -> Telesale
    const cAds = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("pool_ads"), "FACEBOOK", "Pool Ads FB", "0984000405",
        null, null, null, null, null, null, null, null, null, "{}",
      ],
      CASTS.ingestExternal,
    );

    // (6) HRP offboarding with phone whose original recruiter is DISABLED -> fallback to Telesale
    const cHrpLost = await triggerOffboarding({
      projectId: "PROJ_TLS_1PM",
      displayName: "Pool HRP Lost Rec",
      phone: "0984000406",
      cccd: "001095004506",
      providerType: "hrp",
      recruiterId: recHrpDisabledId,
    });

    // (7) Reclaimed HRP cycle (reclaimed_to_pool_count = 1, prev = plainStaffA) -> MUST go to Telesale plainStaffB (not hrpRec and not plainStaffA!)
    const cReclaimed = await triggerOffboarding({
      projectId: "PROJ_TLS_1PM",
      displayName: "Pool Reclaimed Cycle",
      phone: "0984000407",
      cccd: "001095004507",
      providerType: "hrp",
      recruiterId: recHrpActiveId,
    });
    await db.query(
      `update public.crm_care_cycles
          set reclaimed_to_pool_count = 1,
              previous_assigned_app_user_id = $2::uuid
        where care_cycle_id = $1::uuid`,
      [cReclaimed.cycle.care_cycle_id, actors.plainStaffA.app],
    );

    // (8) Legacy no-phone offboarding cycle (seed phone then remove to simulate legacy queued row)
    //     -> Stop Care (UNREACHABLE_OR_WRONG_NUMBER, do_not_contact = false)
    const cNoPhone = await triggerOffboarding({
      projectId: "PROJ_TLS_1PM",
      displayName: "Pool No Phone Worker",
      phone: "0983000508",
      cccd: "001095004508",
    });
    await db.query("delete from public.crm_contact_phones where contact_id = $1::uuid", [cNoPhone.cycle.contact_id]);

    const allEight = [
      cHrp.cycle.care_cycle_id,
      cVndA.cycle.care_cycle_id,
      cVndB.cycle.care_cycle_id,
      cWeb.care_cycle_id,
      cAds.care_cycle_id,
      cHrpLost.cycle.care_cycle_id,
      cReclaimed.cycle.care_cycle_id,
      cNoPhone.cycle.care_cycle_id,
    ];

    // 4C. Dry-run preview (p_dry_run = true) -> exact counts, ZERO DB changes
    const preview = await rpcOn(
      db,
      "crm_cleanup_pool_by_standard_rules_v1",
      [actors.manager.auth, actors.manager.app, true, true, true, 500, null, "ALL", null, null, null, null, null, null],
      CASTS.cleanupStandard,
    );
    assert.equal(preview.dry_run, true);
    assert.equal(preview.total_matching, 8);
    assert.equal(preview.to_original_recruiter_count, 1);
    assert.equal(preview.to_vendor_pm_count, 2);
    assert.equal(preview.to_web_pm_count, 1);
    assert.equal(preview.to_telesale_count, 3);
    assert.equal(preview.archive_no_phone_count, 1);
    assert.equal(preview.remaining_queued_count, 0);
    assert.equal(preview.active_telesale_count, 2);

    const { rows: [stillQueued] } = await db.query(
      "select count(*)::int as cnt from public.crm_care_cycles where care_cycle_id = any($1::uuid[]) and queue_state = 'QUEUED' and archived_to_stop_care = false",
      [allEight],
    );
    assert.equal(stillQueued.cnt, 8, "Dry-run must make ZERO DB writes");

    // 4D. Batched execution with p_batch_limit = 3 + idempotency replay check
    const idemB1 = nextIdem("clean_b1");
    const b1 = await rpcOn(
      db,
      "crm_cleanup_pool_by_standard_rules_v1",
      [actors.manager.auth, actors.manager.app, false, true, true, 3, idemB1, "ALL", null, null, null, null, null, null],
      CASTS.cleanupStandard,
    );
    assert.equal(b1.dry_run, false);
    assert.equal(b1.processed_count, 3);
    assert.equal(b1.has_more, true);
    assert.equal(b1.remaining_actionable_count, 5);

    // Replay Batch 1 with same idempotency_key -> identical cached payload, ZERO extra rows mutated
    const b1Replay = await rpcOn(
      db,
      "crm_cleanup_pool_by_standard_rules_v1",
      [actors.manager.auth, actors.manager.app, false, true, true, 3, idemB1, "ALL", null, null, null, null, null, null],
      CASTS.cleanupStandard,
    );
    assert.equal(b1.replayed, false);
    assert.deepEqual(b1Replay, { ...b1, replayed: true }, "Idempotency replay must return exact cached result with replayed=true");

    const b2 = await rpcOn(
      db,
      "crm_cleanup_pool_by_standard_rules_v1",
      [actors.manager.auth, actors.manager.app, false, true, true, 3, nextIdem("clean_b2"), "ALL", null, null, null, null, null, null],
      CASTS.cleanupStandard,
    );
    assert.equal(b2.processed_count, 3);
    assert.equal(b2.has_more, true);
    assert.equal(b2.remaining_actionable_count, 2);

    const b3 = await rpcOn(
      db,
      "crm_cleanup_pool_by_standard_rules_v1",
      [actors.manager.auth, actors.manager.app, false, true, true, 3, nextIdem("clean_b3"), "ALL", null, null, null, null, null, null],
      CASTS.cleanupStandard,
    );
    assert.equal(b3.processed_count, 2);
    assert.equal(b3.has_more, false);
    assert.equal(b3.remaining_actionable_count, 0);

    // Aggregate counts across all 3 batches match dry-run preview 100%
    assert.equal(b1.to_original_recruiter_count + b2.to_original_recruiter_count + b3.to_original_recruiter_count, 1);
    assert.equal(b1.to_vendor_pm_count + b2.to_vendor_pm_count + b3.to_vendor_pm_count, 2);
    assert.equal(b1.to_web_pm_count + b2.to_web_pm_count + b3.to_web_pm_count, 1);
    assert.equal(b1.to_telesale_count + b2.to_telesale_count + b3.to_telesale_count, 3);
    assert.equal(b1.archive_no_phone_count + b2.archive_no_phone_count + b3.archive_no_phone_count, 1);

    // 4E. Verify exact DB state of every single one of the 8 cycles
    const { rows: finalRows } = await db.query(
      `select c.care_cycle_id::text, c.queue_state, c.stage,
              c.assigned_app_user_id::text, c.assignment_origin, c.priority_reclaim_due_at,
              c.archived_to_stop_care, c.stop_care_reason_code, ct.do_not_contact
         from public.crm_care_cycles c
         join public.crm_contacts ct on ct.contact_id = c.contact_id
        where c.care_cycle_id = any($1::uuid[])`,
      [allEight],
    );
    const f = Object.fromEntries(finalRows.map((r) => [r.care_cycle_id, r]));

    // (1) HRP -> actors.hrpRec (X1)
    assert.equal(f[cHrp.cycle.care_cycle_id].queue_state, "ASSIGNED");
    assert.equal(f[cHrp.cycle.care_cycle_id].assigned_app_user_id, actors.hrpRec.app);
    assert.equal(f[cHrp.cycle.care_cycle_id].assignment_origin, "PRIORITY_OFFBOARDING_RECRUITER");
    assert.ok(f[cHrp.cycle.care_cycle_id].priority_reclaim_due_at);

    // (2 & 3) 2 Vendors -> balanced 1 each across pmMultiA & pmMultiB (X3, bypassed daily_cap=1)
    const vndPms = [
      f[cVndA.cycle.care_cycle_id].assigned_app_user_id,
      f[cVndB.cycle.care_cycle_id].assigned_app_user_id,
    ].sort();
    assert.deepEqual(vndPms, [actors.pmMultiA.app, actors.pmMultiB.app].sort(), "2 Vendor rows must balance across both PMs bypassing daily_cap");
    assert.equal(f[cVndA.cycle.care_cycle_id].assignment_origin, "PRIORITY_OFFBOARDING_VENDOR_PM");
    assert.equal(f[cVndB.cycle.care_cycle_id].assignment_origin, "PRIORITY_OFFBOARDING_VENDOR_PM");

    // (4) Web -> actors.pmSingle (X2)
    assert.equal(f[cWeb.care_cycle_id].assigned_app_user_id, actors.pmSingle.app);
    assert.equal(f[cWeb.care_cycle_id].assignment_origin, "PRIORITY_WEB_PROJECT_PM");

    // (5 & 6) Ads & lost-recruiter HRP -> Telesale team
    for (const cid of [cAds.care_cycle_id, cHrpLost.cycle.care_cycle_id]) {
      assert.equal(f[cid].queue_state, "ASSIGNED");
      assert.equal(f[cid].assignment_origin, "WEIGHTED_AUTO_DISPATCH");
      assert.ok(
        f[cid].assigned_app_user_id === actors.plainStaffA.app ||
          f[cid].assigned_app_user_id === actors.plainStaffB.app,
      );
    }

    // (7) Reclaimed HRP -> plainStaffB (excluded previous owner plainStaffA!)
    assert.equal(f[cReclaimed.cycle.care_cycle_id].queue_state, "ASSIGNED");
    assert.equal(f[cReclaimed.cycle.care_cycle_id].assignment_origin, "WEIGHTED_AUTO_DISPATCH");
    assert.equal(f[cReclaimed.cycle.care_cycle_id].assigned_app_user_id, actors.plainStaffB.app);

    // (8) No-phone -> Stop Care with UNREACHABLE_OR_WRONG_NUMBER & do_not_contact = FALSE
    const noPhoneRow = f[cNoPhone.cycle.care_cycle_id];
    assert.equal(noPhoneRow.queue_state, "CLOSED");
    assert.equal(noPhoneRow.stage, "CLOSED_NO_CONVERT");
    assert.equal(noPhoneRow.archived_to_stop_care, true);
    assert.equal(noPhoneRow.stop_care_reason_code, "UNREACHABLE_OR_WRONG_NUMBER");
    assert.equal(noPhoneRow.do_not_contact, false, "No-phone cleanup MUST NEVER set do_not_contact = true");

    // 4F. Reopen proof: when that same contact later provides a phone & applies via Ads/Web, a new active cycle opens!
    await db.query(
      `insert into public.crm_contact_phones (contact_id, phone_normalized, is_primary, active)
       values ($1::uuid, '0984000499', true, true)`,
      [cNoPhone.cycle.contact_id],
    );
    await updatePolicyV3(actors.admin, { auto_assign_ads_lead_to_telesale: true });
    const reopened = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        nextIdem("reopen_nophone"), "FACEBOOK", "Pool No Phone Worker", "0984000499",
        null, null, null, null, null, null, null, null, null, "{}",
      ],
      CASTS.ingestExternal,
    );
    assert.equal(reopened.dedup_outcome, "REUSED_CONTACT_NEW_CYCLE", "Previously phone-less Stop Care contact must reopen cleanly when phone arrives");
    assert.equal(reopened.contact_id, cNoPhone.cycle.contact_id);
    assert.equal(reopened.queue_state, "ASSIGNED");

    // 4G. Should Fix #2 + Must Fix #3 lookahead verification:
    //     (a) WEB_PORTAL with target_brief_id on 2-PM project (PROJ_TLS_2PM) honors brief creator PM (pmMultiB)
    //         even when pmMultiA has much higher weight (5.0 vs 1.0)!
    //     (b) With archive_no_phone = false and 1 actionable + 1 phone-less row, batch_limit = 1 finishes with
    //         processed_count = 1, has_more = false, remaining_actionable_count = 0, remaining_queued_count = 1.
    await db.query(
      "update public.crm_care_cycles set queue_state = 'CLOSED', stage = 'CLOSED_NO_CONVERT', priority_reclaim_due_at = null, closed_at = now() where queue_state in ('QUEUED', 'ASSIGNED')",
    );
    await updatePolicyV3(actors.admin, {
      auto_assign_offboarding_to_recruiter: false,
      auto_assign_web_lead_to_pm: false,
      auto_assign_vendor_offboarding_to_pm: false,
      auto_weighted_dispatch_enabled: false,
      auto_assign_ads_lead_to_telesale: false,
    });
    const { rows: [parkRow] } = await db.query(
      "select industrial_park_id::text from public.industrial_parks where active = true limit 1",
    );
    assert.ok(parkRow?.industrial_park_id, "Active industrial park must exist");
    const briefCreated = await rpcOn(
      db,
      "recruitment_post_create",
      [
        actors.pmMultiB.auth,
        actors.pmMultiB.app,
        JSON.stringify({
          project_id: "PROJ_TLS_2PM",
          industrial_park_id: parkRow.industrial_park_id,
          general: {
            customer_name: "Khách Hàng Brief Creator PMB",
            investment_origin: "Nhật Bản",
            manufacturing_industry: "Điện tử",
            job_description: "Lắp ráp linh kiện",
            environment_types: ["CLEAN_ROOM"],
            work_postures: ["SITTING"],
            shift_pattern: "TWO_SHIFTS",
            shift_details: "Ca ngày 08h-20h",
            manager_name: "PM B",
            manager_phone: "0911222352",
            labor_type_keys: ["CHINH_THUC"],
            supply_schedule_text: "Đón cổng 07h30",
            expected_headcount: 50,
          },
          candidate: {
            age_min: 18,
            age_max: 40,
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
            attendance_bonus_conditions: "Không nghỉ",
            living_allowance_vnd: "800000",
            living_allowance_conditions: "Nhà ở",
            seniority_allowance_vnd: null,
            seniority_allowance_conditions: null,
            eyesight_allowance_vnd: null,
            eyesight_allowance_conditions: null,
            other_allowance_text: null,
            average_income_min_vnd: "9000000",
            average_income_max_vnd: "12000000",
            salary_payment_schedule: "Ngày 10",
            salary_advance_available: false,
            salary_advance_amount_vnd: null,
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
        }),
        nextUuid(),
      ],
      CASTS.createPost,
    );
    const briefIdPmB = briefCreated.post.brief_id;
    assert.ok(briefIdPmB);

    // Give pmMultiA 5.0 weight vs pmMultiB 1.0 weight so ONLY brief-creator preference picks pmMultiB!
    await setTelesaleWeight(actors.admin, actors.pmMultiA, { weight: 5, enabled: true, maxOpen: null, isTelesale: false });
    await setTelesaleWeight(actors.admin, actors.pmMultiB, { weight: 1, enabled: true, maxOpen: null, isTelesale: false });

    const cWebBrief = await ingestWebPortalLead({
      fullName: "Pool Web Brief Creator PMB",
      phone: "0984000488",
      projectId: "PROJ_TLS_2PM",
    });
    await db.query(
      "update public.crm_care_cycles set target_brief_id = $2::uuid where care_cycle_id = $1::uuid",
      [cWebBrief.care_cycle_id, briefIdPmB],
    );

    const cNoPhoneSkip = await triggerOffboarding({
      projectId: "PROJ_TLS_2PM",
      displayName: "Pool NoPhone Unactionable",
      phone: "0983000589",
      cccd: "001095004589",
    });
    await db.query("delete from public.crm_contact_phones where contact_id = $1::uuid", [cNoPhoneSkip.cycle.contact_id]);
    assert.equal(cNoPhoneSkip.cycle.queue_state, "QUEUED");

    const edgeBatch = await rpcOn(
      db,
      "crm_cleanup_pool_by_standard_rules_v1",
      [actors.manager.auth, actors.manager.app, false, true, false, 1, nextIdem("clean_edge"), "ALL", null, null, null, null, null, null],
      CASTS.cleanupStandard,
    );
    assert.equal(edgeBatch.processed_count, 1);
    assert.equal(edgeBatch.to_web_pm_count, 1);
    assert.equal(edgeBatch.has_more, false, "Lookahead must detect 0 remaining actionable rows when only phone-less unactionable row remains");
    assert.equal(edgeBatch.remaining_actionable_count, 0);
    assert.equal(edgeBatch.remaining_queued_count, 1);

    const { rows: [cWebBriefAfter] } = await db.query(
      "select queue_state, assigned_app_user_id::text, assignment_origin from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [cWebBrief.care_cycle_id],
    );
    assert.equal(cWebBriefAfter.queue_state, "ASSIGNED");
    assert.equal(cWebBriefAfter.assignment_origin, "PRIORITY_WEB_PROJECT_PM");
    assert.equal(cWebBriefAfter.assigned_app_user_id, actors.pmMultiB.app, "Cleanup WEB_PORTAL must honor target_brief_id creator PM (pmMultiB)");
  });

  it("5. Preserves backward compatibility for v1/v2 policy & v1 dispatch-weight RPCs with zero PGRST203 overloads", async () => {
    const { rows: sigRows } = await db.query(
      `select p.proname, p.pronargs
         from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in (
            'crm_update_policy_settings_v1',
            'crm_update_policy_settings_v2',
            'crm_update_policy_settings_v3',
            'crm_upsert_dispatch_weight_v1',
            'crm_upsert_dispatch_weight_v2',
            'crm_cleanup_pool_by_standard_rules_v1'
          )
        order by p.proname`,
    );
    assert.deepEqual(sigRows, [
      { proname: "crm_cleanup_pool_by_standard_rules_v1", pronargs: 14 },
      { proname: "crm_update_policy_settings_v1", pronargs: 18 },
      { proname: "crm_update_policy_settings_v2", pronargs: 21 },
      { proname: "crm_update_policy_settings_v3", pronargs: 22 },
      { proname: "crm_upsert_dispatch_weight_v1", pronargs: 9 },
      { proname: "crm_upsert_dispatch_weight_v2", pronargs: 10 },
    ]);

    // Set auto_assign_ads_lead_to_telesale = false via v3, then call v1 and v2 -> value must be preserved!
    await updatePolicyV3(actors.admin, { auto_assign_ads_lead_to_telesale: false });
    const cur1 = (await rpcOn(db, "crm_get_policy_and_presets_v1", [actors.admin.auth, actors.admin.app], CASTS.actorPair)).policy;
    assert.equal(cur1.auto_assign_ads_lead_to_telesale, false);

    const afterV1 = await rpcOn(
      db,
      "crm_update_policy_settings_v1",
      [
        actors.admin.auth, actors.admin.app, cur1.version,
        cur1.lead_protection_window_days, cur1.appointment_protection_grace_days,
        cur1.handoff_auto_match_days, cur1.unworked_reclaim_hours,
        cur1.default_offboarding_cooldown_days, cur1.recare_cooldown_after_closed_cycle_days,
        cur1.excluded_leave_reason_keywords, cur1.allow_agent_self_claim_queue,
        "v1 compat", nextIdem("compat_v1"),
        cur1.auto_assign_offboarding_to_recruiter, cur1.recruiter_offboarding_priority_days,
        cur1.auto_assign_web_lead_to_pm, cur1.web_lead_pm_priority_days,
        cur1.auto_weighted_dispatch_enabled,
      ],
      CASTS.updatePolicyV1,
    );
    assert.equal(afterV1.policy.version, cur1.version + 1);

    const cur2 = (await rpcOn(db, "crm_get_policy_and_presets_v1", [actors.admin.auth, actors.admin.app], CASTS.actorPair)).policy;
    assert.equal(cur2.auto_assign_ads_lead_to_telesale, false, "v1 update must preserve auto_assign_ads_lead_to_telesale");

    const afterV2 = await rpcOn(
      db,
      "crm_update_policy_settings_v2",
      [
        actors.admin.auth, actors.admin.app, cur2.version,
        cur2.lead_protection_window_days, cur2.appointment_protection_grace_days,
        cur2.handoff_auto_match_days, cur2.unworked_reclaim_hours,
        cur2.default_offboarding_cooldown_days, cur2.recare_cooldown_after_closed_cycle_days,
        cur2.excluded_leave_reason_keywords, cur2.allow_agent_self_claim_queue,
        "v2 compat", nextIdem("compat_v2"),
        cur2.auto_assign_offboarding_to_recruiter, cur2.recruiter_offboarding_priority_days,
        cur2.auto_assign_web_lead_to_pm, cur2.web_lead_pm_priority_days,
        cur2.auto_weighted_dispatch_enabled,
        cur2.auto_assign_vendor_offboarding_to_pm, cur2.vendor_offboarding_pm_priority_days,
        cur2.vendor_offboarding_pm_daily_cap,
      ],
      CASTS.updatePolicyV2,
    );
    assert.equal(afterV2.policy.version, cur2.version + 1);
    const cur3 = (await rpcOn(db, "crm_get_policy_and_presets_v1", [actors.admin.auth, actors.admin.app], CASTS.actorPair)).policy;
    assert.equal(cur3.auto_assign_ads_lead_to_telesale, false, "v2 update must preserve auto_assign_ads_lead_to_telesale");

    // crm_upsert_dispatch_weight_v1 preserves existing is_telesale = true on plainStaffA
    const { rows: [wtBefore] } = await db.query(
      "select version, is_telesale from public.crm_agent_dispatch_weights where app_user_id = $1::uuid",
      [actors.plainStaffA.app],
    );
    assert.equal(wtBefore.is_telesale, true);

    await rpcOn(
      db,
      "crm_upsert_dispatch_weight_v1",
      [actors.admin.auth, actors.admin.app, actors.plainStaffA.app, 2.5, true, 50, "v1 weight compat", wtBefore.version, nextIdem("wtv1_compat")],
      CASTS.upsertWeightV1,
    );
    const { rows: [wtAfter] } = await db.query(
      "select allocation_weight, max_open_assigned, is_telesale from public.crm_agent_dispatch_weights where app_user_id = $1::uuid",
      [actors.plainStaffA.app],
    );
    assert.equal(Number(wtAfter.allocation_weight), 2.5);
    assert.equal(wtAfter.max_open_assigned, 50);
    assert.equal(wtAfter.is_telesale, true, "v1 weight upsert must preserve is_telesale = true");
  });

  it("6. Migration #383: Multi-Fanpage branch-scoped routing, fail-open unconfigured page, desired_brief_id resolution, and v5 filters/analytics", async () => {
    // Re-enable auto_assign_ads_lead_to_telesale and ensure plainStaffA & plainStaffB are active telesales
    await updatePolicyV3(actors.admin, { auto_assign_ads_lead_to_telesale: true });
    await setTelesaleWeight(actors.admin, actors.plainStaffA, { weight: 1, enabled: true, isTelesale: true });
    await setTelesaleWeight(actors.admin, actors.plainStaffB, { weight: 1, enabled: true, isTelesale: true });

    // Create 3 branches: BN (plainStaffA), VP (plainStaffB), EMPTY (0 telesales)
    const branchBn = nextUuid();
    const branchVp = nextUuid();
    const branchEmpty = nextUuid();
    await db.query(
      `insert into public.attendance_branches (branch_id, branch_code, display_name, active, version, updated_by_user_id)
       values ($1::uuid, 'BN_M383', 'Chi nhánh Bắc Ninh 383', true, 1, $4::uuid),
              ($2::uuid, 'VP_M383', 'Chi nhánh Vĩnh Phúc 383', true, 1, $4::uuid),
              ($3::uuid, 'EM_M383', 'Chi nhánh Trống 383', true, 1, $4::uuid)`,
      [branchBn, branchVp, branchEmpty, OWNER.app],
    );
    await db.query(
      `insert into public.attendance_branch_assignments (branch_id, app_user_id, valid_from, assigned_by_user_id, idempotency_key, request_fingerprint)
       values ($1::uuid, $2::uuid, '2025-01-01', $5::uuid, $6::uuid, repeat('a', 64)),
              ($3::uuid, $4::uuid, '2025-01-01', $5::uuid, $7::uuid, repeat('b', 64))`,
      [branchBn, actors.plainStaffA.app, branchVp, actors.plainStaffB.app, OWNER.app, nextUuid(), nextUuid()],
    );

    // Reuse existing published recruitment brief from test 4 so desired_brief_id resolves to its project_id
    const { rows: [briefRow] } = await db.query(
      "select brief_id::text as brief_id, project_id from public.recruitment_project_briefs where project_id is not null order by updated_at desc limit 1",
    );
    assert.ok(briefRow?.brief_id && briefRow?.project_id, "Seeded recruitment brief must exist");
    const briefId = briefRow.brief_id;
    const expectedBriefProjectId = briefRow.project_id;

    // Register 3 Facebook Fanpages via crm_upsert_channel_account_v2 (default app_id for FACEBOOK_PAGE)
    const pageBnRes = await rpcOn(
      db,
      "crm_upsert_channel_account_v2",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "FACEBOOK_PAGE", "fb_page_bn_383", "Fanpage Bắc Ninh 383",
        null, null, null, null, null, null, null, null, true, nextIdem("ch_bn"),
        branchBn, "BRANCH_WEIGHTED_POOL", [], false, null,
      ],
      CASTS.upsertChannelV2,
    );
    const pageBnId = pageBnRes.channel_account.channel_account_id;
    assert.equal(pageBnRes.channel_account.app_id, "1306132111728002");
    assert.equal(pageBnRes.channel_account.branch_id, branchBn);

    const pageVpRes = await rpcOn(
      db,
      "crm_upsert_channel_account_v2",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "FACEBOOK_PAGE", "fb_page_vp_383", "Fanpage Vĩnh Phúc 383",
        null, null, null, null, null, null, null, null, true, nextIdem("ch_vp"),
        branchVp, "BRANCH_WEIGHTED_POOL", [], false, "PROJ_TLS_1PM",
      ],
      CASTS.upsertChannelV2,
    );
    const pageVpId = pageVpRes.channel_account.channel_account_id;

    const pageEmptyRes = await rpcOn(
      db,
      "crm_upsert_channel_account_v2",
      [
        actors.admin.auth, actors.admin.app, null, null,
        "FACEBOOK_PAGE", "fb_page_empty_383", "Fanpage Trống 383",
        null, null, null, null, null, null, null, null, true, nextIdem("ch_em"),
        branchEmpty, "BRANCH_WEIGHTED_POOL", [], false, null,
      ],
      CASTS.upsertChannelV2,
    );
    const pageEmptyId = pageEmptyRes.channel_account.channel_account_id;

    // 1. Lead from Fanpage BN routes strictly to plainStaffA (Branch BN), strips _bi_ingest_meta, resolves desired_brief_id
    const leadBn = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        `fb-leadgen:fb_page_bn_383:${nextIdem("lgbn")}`,
        "FACEBOOK", "Ứng viên BN 383", "0913830001", null, null, null, null,
        "Bắc Ninh", "Quan tâm ca ngày", 1998, "FEMALE", "facebook:fb_page_bn_383:lg1",
        {
          leadgen_id: "lg1",
          _bi_ingest_meta: {
            facebook_page_id: "fb_page_bn_383",
            facebook_page_name: "Fanpage Bắc Ninh 383",
            entry_type: "LEAD_FORM",
            desired_brief_id: briefId,
            form_id: "form_bn_1",
            ad_id: "ad_bn_1",
            ad_name: "Ads BN Tháng 12",
            adset_id: "adset_bn_1",
            adset_name: "BN 18-35",
            fb_campaign_id: "camp_bn_1",
            fb_campaign_name: "Chiến dịch BN Q4",
            metadata_confidence: "FULL",
          },
        },
      ],
      CASTS.ingestExternal,
    );
    assert.equal(leadBn.queue_state, "ASSIGNED");
    assert.equal(leadBn.assigned_app_user_id, actors.plainStaffA.app, "BN Fanpage lead must route strictly to Branch BN telesale (plainStaffA)");
    assert.equal(leadBn.unconfigured_page ?? false, false);

    const { rows: [bnCycle] } = await db.query(
      "select target_project_id, source_branch_id::text, source_channel_account_id::text, latest_entry_type, latest_ad_id, latest_ad_name, latest_fb_campaign_name from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadBn.care_cycle_id],
    );
    assert.equal(bnCycle.target_project_id, expectedBriefProjectId, "desired_brief_id must auto-resolve to brief's project_id");
    assert.equal(bnCycle.source_branch_id, branchBn);
    assert.equal(bnCycle.source_channel_account_id, pageBnId);
    assert.equal(bnCycle.latest_entry_type, "LEAD_FORM");
    assert.equal(bnCycle.latest_ad_id, "ad_bn_1");
    assert.equal(bnCycle.latest_ad_name, "Ads BN Tháng 12");
    assert.equal(bnCycle.latest_fb_campaign_name, "Chiến dịch BN Q4");

    const { rows: [bnSrc] } = await db.query(
      "select raw_context ? '_bi_ingest_meta' as has_internal_meta, raw_context->>'leadgen_id' as leadgen_id from public.crm_lead_sources where lead_source_id = $1::uuid",
      [leadBn.lead_source_id],
    );
    assert.equal(bnSrc.has_internal_meta, false, "_bi_ingest_meta must be stripped from stored raw_context");
    assert.equal(bnSrc.leadgen_id, "lg1");

    // 2. Lead from Fanpage VP routes strictly to plainStaffB (Branch VP) & inherits default_project_id
    const leadVp = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        `fb-msg-lead:fb_page_vp_383:${nextIdem("msgvp")}`,
        "FACEBOOK", "Ứng viên VP 383", "0913830002", null, null, null, null,
        "Vĩnh Phúc", null, 1999, "MALE", "facebook:fb_page_vp_383:psid1",
        {
          _bi_ingest_meta: {
            facebook_page_id: "fb_page_vp_383",
            entry_type: "CLICK_TO_MESSENGER",
            psid: "psid1",
            ad_id: "ad_vp_1",
            metadata_confidence: "ID_ONLY",
          },
        },
      ],
      CASTS.ingestExternal,
    );
    assert.equal(leadVp.queue_state, "ASSIGNED");
    assert.equal(leadVp.assigned_app_user_id, actors.plainStaffB.app, "VP Fanpage lead must route strictly to Branch VP telesale (plainStaffB)");
    const { rows: [vpCycle] } = await db.query(
      "select target_project_id, source_branch_id::text, source_channel_account_id::text from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadVp.care_cycle_id],
    );
    assert.equal(vpCycle.source_branch_id, branchVp);
    assert.equal(vpCycle.source_channel_account_id, pageVpId);
    assert.equal(vpCycle.target_project_id, "PROJ_TLS_1PM", "VP Fanpage lead must inherit default_project_id");

    // 3. Lead from Fanpage EMPTY (0 eligible telesales in that branch) stays QUEUED — NEVER leaks to BN/VP!
    const leadEmpty = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        `fb-leadgen:fb_page_empty_383:${nextIdem("lgem")}`,
        "FACEBOOK", "Ứng viên Trống 383", "0913830003", null, null, null, null,
        null, null, null, null, null,
        {
          _bi_ingest_meta: {
            facebook_page_id: "fb_page_empty_383",
            entry_type: "LEAD_FORM",
          },
        },
      ],
      CASTS.ingestExternal,
    );
    assert.equal(leadEmpty.queue_state, "QUEUED", "Branch with 0 telesales must keep lead QUEUED and never leak cross-branch");
    assert.equal(leadEmpty.assigned_app_user_id ?? null, null);
    assert.equal(leadEmpty.unconfigured_page ?? false, false);
    const { rows: [emCycle] } = await db.query(
      "select queue_state, assigned_app_user_id, source_branch_id::text, source_channel_account_id::text from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadEmpty.care_cycle_id],
    );
    assert.equal(emCycle.queue_state, "QUEUED");
    assert.equal(emCycle.assigned_app_user_id, null);
    assert.equal(emCycle.source_branch_id, branchEmpty);
    assert.equal(emCycle.source_channel_account_id, pageEmptyId);

    // 4. Unconfigured facebook_page_id fails OPEN (returns 200-equivalent payload with unconfigured_page=true, QUEUED)
    const leadUnconf = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        `fb-cmt:fb_page_unknown_999:${nextIdem("cmt9")}`,
        "FACEBOOK", "Ứng viên Chưa Cấu Hình 383", "0913830004", null, null, null, null,
        null, null, null, null, null,
        {
          _bi_ingest_meta: {
            facebook_page_id: "fb_page_unknown_999",
            facebook_page_name: "Page Mới Tạo Chưa Map",
            entry_type: "COMMENT",
          },
        },
      ],
      CASTS.ingestExternal,
    );
    assert.equal(leadUnconf.queue_state, "QUEUED");
    assert.equal(leadUnconf.unconfigured_page, true);
    assert.equal(leadUnconf.facebook_page_id, "fb_page_unknown_999");
    const { rows: [unconfCycle] } = await db.query(
      "select queue_state, source_branch_id, source_channel_account_id, latest_entry_type from public.crm_care_cycles where care_cycle_id = $1::uuid",
      [leadUnconf.care_cycle_id],
    );
    assert.equal(unconfCycle.queue_state, "QUEUED");
    assert.equal(unconfCycle.source_channel_account_id, null);
    assert.equal(unconfCycle.source_branch_id, null);
    assert.equal(unconfCycle.latest_entry_type, "COMMENT");

    // 5. crm_list_care_cycles_v5 filters cleanly by p_source_branch_id and p_source_channel_account_id
    const v5Bn = await rpcOn(
      db,
      "crm_list_care_cycles_v5",
      [
        actors.manager.auth, actors.manager.app, null, null, "FACEBOOK",
        null, null, null, null, null, false, false, false, 1, 20, null,
        null, "ALL", null, null, null, null, false, null,
        branchBn, pageBnId,
      ],
      CASTS.listCyclesV5,
    );
    assert.equal(v5Bn.items.length, 1);
    assert.equal(v5Bn.items[0].care_cycle_id, leadBn.care_cycle_id);
    assert.equal(v5Bn.items[0].source_branch_name, "Chi nhánh Bắc Ninh 383");
    assert.equal(v5Bn.items[0].source_channel_name, "Fanpage Bắc Ninh 383");
    assert.equal(v5Bn.items[0].latest_ad_name, "Ads BN Tháng 12");

    // 6. crm_get_reference_catalogs_v1 returns branches & channels; crm_get_analytics_summary_v1 returns by_channel_account & by_branch
    const catalogs = await rpcOn(db, "crm_get_reference_catalogs_v1", [actors.manager.auth, actors.manager.app], CASTS.actorPair);
    assert.ok(catalogs.branches.some((b) => b.branch_id === branchBn));
    assert.ok(catalogs.channels.some((c) => c.channel_account_id === pageBnId));

    const analytics = await rpcOn(
      db,
      "crm_get_analytics_summary_v1",
      [actors.bod.auth, actors.bod.app, null, null, "FACEBOOK", null, null],
      CASTS.analyticsSummary,
    );
    assert.ok(Array.isArray(analytics.by_channel_account));
    assert.ok(Array.isArray(analytics.by_branch));
    assert.ok(analytics.by_channel_account.some((x) => x.channel_account_id === pageBnId && x.cycle_count >= 1));
    assert.ok(analytics.by_branch.some((x) => x.branch_id === branchBn && x.cycle_count >= 1));

    // 7. Migration #385: Legacy n8n raw_context keys (page_id, page_ten, quang_cao, quang_cao_id, nguoi_gui)
    //    auto-resolve channel account, branch routing, entry_type, and clean ad_name without top-level Phase 1 keys
    const leadLegacy = await rpcOn(
      db,
      "crm_ingest_external_lead_v1",
      [
        `n8n-oa-facebook-0913850001-${nextIdem("leg1")}`,
        "FACEBOOK", "Ứng viên Legacy n8n 385", "0913850001", null, null, null, null,
        "Bắc Ninh", "Mong muốn: Làm phòng thường", 1997, null, "facebook:fb_page_bn_383:psid_legacy_385",
        {
          kenh: "facebook",
          page_id: "fb_page_bn_383",
          page_ten: "Fanpage Bắc Ninh 383",
          nguoi_gui: "psid_legacy_385",
          quang_cao: "EP vina (ad_id: 52569962585425)",
          quang_cao_id: "52569962585425",
        },
      ],
      CASTS.ingestExternal,
    );
    assert.equal(leadLegacy.queue_state, "ASSIGNED");
    assert.equal(leadLegacy.assigned_app_user_id, actors.plainStaffA.app, "Legacy raw_context page_id must still route strictly to BN branch Telesale");
    const { rows: [legCycle] } = await db.query(
      `select source_branch_id, source_channel_account_id, source_external_account_id,
              latest_entry_type, latest_ad_id, latest_ad_name
         from public.crm_care_cycles where care_cycle_id = $1::uuid`,
      [leadLegacy.care_cycle_id],
    );
    assert.equal(legCycle.source_branch_id, branchBn);
    assert.equal(legCycle.source_channel_account_id, pageBnId);
    assert.equal(legCycle.source_external_account_id, "fb_page_bn_383");
    assert.equal(legCycle.latest_entry_type, "CLICK_TO_MESSENGER");
    assert.equal(legCycle.latest_ad_id, "52569962585425");
    assert.equal(legCycle.latest_ad_name, "EP vina");

    const v5Legacy = await rpcOn(
      db,
      "crm_list_care_cycles_v5",
      [
        actors.manager.auth, actors.manager.app, null, null, "FACEBOOK",
        null, null, null, null, "0913850001", false, false, false, 1, 20, null,
        null, "ALL", null, null, null, null, false, null,
        branchBn, pageBnId,
      ],
      CASTS.listCyclesV5,
    );
    assert.equal(v5Legacy.items.length, 1);
    assert.equal(v5Legacy.items[0].source_channel_name, "Fanpage Bắc Ninh 383");
    assert.equal(v5Legacy.items[0].source_branch_name, "Chi nhánh Bắc Ninh 383");
    assert.equal(v5Legacy.items[0].latest_ad_name, "EP vina");
    assert.equal(v5Legacy.items[0].latest_entry_type, "CLICK_TO_MESSENGER");
  });

  it("7. Migration #400 RECALL_TO_POOL: manager recalls selected or all open leads of 1 agent to Kho chung without triggering weighted auto-redispatch", async () => {
    // Enable auto_weighted_dispatch_enabled = true to PROVE RECALL_TO_POOL holds leads in QUEUED!
    await updatePolicyV3(actors.admin, {
      auto_weighted_dispatch_enabled: true,
      auto_assign_ads_lead_to_telesale: false,
    });

    // Seed 3 fresh ASSIGNED cycles owned by actors.agentOnly
    const cIds = [];
    for (let i = 1; i <= 3; i++) {
      const ing = await rpcOn(
        db,
        "crm_ingest_external_lead_v1",
        [
          nextIdem(`recall400_${i}`), "FACEBOOK", `Lead Recall 400 #${i}`, `098940010${i}`,
          null, null, null, null, null, null, null, null, null, "{}",
        ],
        CASTS.ingestExternal,
      );
      cIds.push(ing.care_cycle_id);
    }

    const asgRes = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "ASSIGN",
        cIds, actors.agentOnly.app, null, "Seed recall 400", nextIdem("asg_rec400"),
        "ALL", null, null, null, null, null, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(asgRes.affected_count, 3);

    // Non-manager MUST be forbidden
    await expectRpcError(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.agentOnly.auth, actors.agentOnly.app, "RECALL_TO_POOL",
        [cIds[0]], null, null, "Agent cannot recall", nextIdem("rec400_forb"),
        "ALL", null, null, null, null, null, true, null,
      ],
      CASTS.assignClaimV3,
      "PT403",
      /CRM_FORBIDDEN/,
    );

    // Mode A: Selected recall (1 cycle) -> stays QUEUED despite auto_weighted_dispatch_enabled = true
    const selRes = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "RECALL_TO_POOL",
        [cIds[0]], null, null, "Thu hồi lẻ 1 số về kho", nextIdem("rec400_sel"),
        "ALL", null, null, null, null, null, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(selRes.affected_count, 1);
    assert.equal(selRes.dispatched_count, 0, "RECALL_TO_POOL must NEVER auto-redispatch to Telesale");
    assert.deepEqual(selRes.affected_cycle_ids, [cIds[0]]);

    const { rows: [c0After] } = await db.query(
      `select queue_state, assigned_app_user_id, previous_assigned_app_user_id::text,
              last_reclaim_reason, reclaimed_to_pool_count
         from public.crm_care_cycles where care_cycle_id = $1::uuid`,
      [cIds[0]],
    );
    assert.equal(c0After.queue_state, "QUEUED");
    assert.equal(c0After.assigned_app_user_id, null);
    assert.equal(c0After.previous_assigned_app_user_id, actors.agentOnly.app);
    assert.equal(c0After.last_reclaim_reason, "Thu hồi lẻ 1 số về kho");
    assert.equal(c0After.reclaimed_to_pool_count, 1);

    // Mode B: Full-assignee recall (remaining 2 cycles of actors.agentOnly)
    const allRes = await rpcOn(
      db,
      "crm_assign_or_claim_cycles_v3",
      [
        actors.manager.auth, actors.manager.app, "RECALL_TO_POOL",
        [], actors.agentOnly.app, null, "Nhân sự nghỉ việc riêng 3 ngày", nextIdem("rec400_all"),
        "ALL", null, null, null, null, null, true, null,
      ],
      CASTS.assignClaimV3,
    );
    assert.equal(allRes.affected_count, 2);
    assert.equal(allRes.dispatched_count, 0);

    const { rows: remAfter } = await db.query(
      `select care_cycle_id::text, queue_state, assigned_app_user_id, previous_assigned_app_user_id::text, last_reclaim_reason
         from public.crm_care_cycles where care_cycle_id = any($1::uuid[])`,
      [[cIds[1], cIds[2]]],
    );
    assert.equal(remAfter.length, 2);
    for (const row of remAfter) {
      assert.equal(row.queue_state, "QUEUED");
      assert.equal(row.assigned_app_user_id, null);
      assert.equal(row.previous_assigned_app_user_id, actors.agentOnly.app);
      assert.equal(row.last_reclaim_reason, "Nhân sự nghỉ việc riêng 3 ngày");
    }

    // Verify audit events logged with recall_mode metadata
    const { rows: evRows } = await db.query(
      `select event_kind, metadata->>'recall_mode' as recall_mode, metadata->>'skip_auto_weighted_dispatch' as skip_flag
         from public.crm_assignment_events
        where care_cycle_id = any($1::uuid[])
          and event_kind = 'RELEASE_TO_POOL'
        order by created_at asc`,
      [cIds],
    );
    assert.equal(evRows.length, 3);
    assert.equal(evRows.filter((e) => e.recall_mode === "SELECTED").length, 1);
    assert.equal(evRows.filter((e) => e.recall_mode === "BY_ASSIGNEE").length, 2);
    assert.ok(evRows.every((e) => e.skip_flag === "true"));
  });
});
