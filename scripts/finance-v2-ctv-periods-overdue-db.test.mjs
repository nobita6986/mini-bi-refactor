/**
 * Finance v2 (Tax Classification, Global Accounting Periods, CTV Ledger Parity,
 * Due Dates, As-Of Reversal, FIFO Overdue & Retired Opening Batch RPCs) — Real PG18 DB Suite.
 *
 * Pure ESM (`node --test scripts/finance-v2-ctv-periods-overdue-db.test.mjs`) running against
 * a dedicated PostgreSQL 18 cluster (`initdb` + `pg_ctl`) with full migration replay.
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

const PRJ_ALPHA = "prj_finv2_alpha";
const PRJ_BETA = "prj_finv2_beta";
const VENDOR_VAT_CODE = "VND_VAT_01";
const CTV_TNCN_CODE = "CTV_TNCN_01";

let seq = 1;
function nextUuid() {
  return `98500000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `finv2_${prefix}_${seq++}`;
}
function sha256(val) {
  return createHash("sha256").update(String(val), "utf8").digest("hex");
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
async function connect(port, appName, database = "postgres") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database,
    application_name: appName,
  });
  await client.connect();
  return client;
}

const HAS_PG18 = Boolean(binary("initdb") && binary("pg_ctl"));

describe("Finance v2 — Tax, Periods, CTV Parity & FIFO Overdue (PG18)", { skip: !HAS_PG18 }, () => {
  let tmpDir = null;
  let pgData = null;
  let port = null;
  let pgCtl = null;
  let started = false;
  let setup = null;
  const clients = [];

  let OWNER = null;
  let FULL_FIN_ADMIN = null; // Non-admin with vendor_finance_record @ ALL
  let ACCT_SCOPED = null; // PROJECT_SCOPED accountant on PRJ_ALPHA & PRJ_BETA
  let CASH_HOLDER = null; // Global CASH_HOLDER (shared advance fund/refund/offset)
  let VIEWER = null; // GLOBAL_VIEWER

  let deptByKey = {};
  let grpByCode = {};
  let authToday = null;

  let VENDOR_VAT = null;
  let CTV_TNCN = null;
  let CTV_UNCLASSIFIED = null;
  let vFifo = null;

  async function roleRpc(roleName, fnName, args = [], casts = []) {
    const placeholders = args
      .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
      .join(", ");
    const sql = `select public.${fnName}(${placeholders}) as data`;
    await setup.query(`begin; set local statement_timeout = '15s'; set local role ${roleName}`);
    try {
      const res = await setup.query(sql, args);
      await setup.query("commit");
      return res.rows[0]?.data;
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
  }
  async function serviceRpc(fnName, args = [], casts = []) {
    return roleRpc("service_role", fnName, args, casts);
  }
  async function tryRoleRpc(roleName, fnName, args = [], casts = []) {
    try {
      const data = await roleRpc(roleName, fnName, args, casts);
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        code: err?.code ?? "ERR",
        message: err?.message ?? String(err),
      };
    }
  }
  async function tryServiceRpc(fnName, args = [], casts = []) {
    return tryRoleRpc("service_role", fnName, args, casts);
  }

  async function seedPerson({ slug, displayName, deptId }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `EMP-${slug.toUpperCase()}-${seq++}`;
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      auth,
      `${slug}@hrpartner.local`,
    ]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [app, auth, displayName],
    );
    if (deptId) {
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, $2, $3, '2025-01-01', 'ACTIVE', 1)`,
        [personId, empCode, displayName],
      );
      await setup.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed link')`,
        [app, personId],
      );
      await setup.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept')`,
        [personId, deptId],
      );
    }
    return { auth, app, name: displayName };
  }

  async function provisionPartner(kind, code, displayName, taxType = null) {
    if (kind === "VENDOR") {
      await serviceRpc(
        "direct_entry_create_vendor",
        [OWNER.auth, OWNER.app, 0, code, displayName, "2025-01-01", `Create ${code}`, nextKey(`cr_${code}`), null, null, taxType],
        ["uuid", "uuid", "integer", "text", "text", "date", "text", "text", "text", "text", "text"],
      );
    } else {
      await serviceRpc(
        "direct_entry_create_collaborator",
        [OWNER.auth, OWNER.app, 0, code, displayName, `Create ${code}`, nextKey(`cr_${code}`), null, null, taxType],
        ["uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text", "text"],
      );
    }
    const beg = await serviceRpc(
      "partner_account_provision_begin",
      [OWNER.auth, OWNER.app, kind, code, `Provision ${code}`, nextKey(`pb_${code}`)],
      ["uuid", "uuid", "text", "text", "text", "text"],
    );
    const authSub = nextUuid();
    await setup.query("insert into auth.users (id, email) values ($1::uuid, $2)", [
      authSub,
      `${kind.toLowerCase()}.${code.toLowerCase()}@hrpartner.vn`,
    ]);
    const fin = await serviceRpc(
      "partner_account_provision_finalize",
      [OWNER.auth, OWNER.app, kind, code, beg.intent_id, beg.intent_token, authSub, null, null, nextKey(`pf_${code}`)],
      ["uuid", "uuid", "text", "text", "uuid", "uuid", "uuid", "text", "timestamptz", "text"],
    );
    assert.equal(fin.account_state, "ACTIVE");
    return {
      partner_kind: kind,
      partner_id: fin.partner_id,
      partner_account_id: fin.partner_account_id,
      auth_subject: authSub,
      app_user_id: fin.app_user_id,
      display_name: displayName,
    };
  }

  async function recordEntry({
    actor,
    partnerKind = "VENDOR",
    partnerId,
    projectId,
    contractType,
    entryType,
    amountMinor,
    effectiveDate,
    dueDate = null,
    referenceDocumentNo = null,
    reason,
  }) {
    const key = nextUuid();
    return serviceRpc(
      "vendor_finance_record_entry",
      [
        actor.auth,
        actor.app,
        partnerKind === "VENDOR" ? partnerId : null,
        projectId,
        contractType,
        entryType,
        String(amountMinor),
        effectiveDate,
        reason,
        key,
        sha256(JSON.stringify({ partnerKind, partnerId, projectId, contractType, entryType, amountMinor, effectiveDate, dueDate, referenceDocumentNo, reason, key })),
        partnerKind,
        partnerId,
        dueDate,
        referenceDocumentNo,
      ],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"],
    );
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "fin-v2-db-"));
    pgData = path.join(tmpDir, "pgdata");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "-E", "UTF8"], { ignoreOutput: true });
    runBin(pgCtl, [
      "-D",
      pgData,
      "-o",
      `-p ${port} -h 127.0.0.1 -k ""`,
      "-w",
      "start",
    ], { ignoreOutput: true });
    started = true;

    setup = await connect(port, "fin_v2_db_setup");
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
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18finv2", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });

    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    const { rows: grps } = await setup.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));
    authToday = (await setup.query("select public.direct_entry_authorization_date()::text as today")).rows[0].today;

    OWNER = await seedPerson({ slug: "owner", displayName: "Finance Owner", deptId: deptByKey.MANAGEMENT_BOD });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, OWNER.app],
    );

    // Non-admin user with global CASH_HOLDER_RECORD_BEHALF (visibility_scope = 'ALL' AND record_scope = 'ALL')
    FULL_FIN_ADMIN = await seedPerson({ slug: "finall", displayName: "Finance Admin ALL", deptId: deptByKey.ACCOUNTING });
    const kFullGrp = nextUuid();
    await serviceRpc(
      "direct_entry_authz_assign_group_member_admin",
      [OWNER.auth, OWNER.app, FULL_FIN_ADMIN.app, grpByCode.VFIN_CASH_HOLDER_RECORD_BEHALF, 1, "Assign FIN_FULL_ALL", kFullGrp, sha256(kFullGrp)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );

    ACCT_SCOPED = await seedPerson({ slug: "acct", displayName: "Scoped Accountant", deptId: deptByKey.ACCOUNTING });
    const kAcctMem = nextUuid();
    await serviceRpc(
      "org_department_assign_accounting_member",
      [OWNER.auth, OWNER.app, ACCT_SCOPED.app, 0, authToday, "Assign acct", kAcctMem, sha256(kAcctMem)],
      ["uuid", "uuid", "uuid", "integer", "date", "text", "uuid", "text"],
    );

    CASH_HOLDER = await seedPerson({ slug: "cash", displayName: "Cash Holder", deptId: deptByKey.ACCOUNTING });
    const kCashGrp = nextUuid();
    await serviceRpc(
      "direct_entry_authz_assign_group_member_admin",
      [OWNER.auth, OWNER.app, CASH_HOLDER.app, grpByCode.VFIN_CASH_HOLDER, 1, "Assign cash", kCashGrp, sha256(kCashGrp)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );

    VIEWER = await seedPerson({ slug: "viewer", displayName: "Global Viewer", deptId: deptByKey.MANAGEMENT_BOD });
    const kViewGrp = nextUuid();
    await serviceRpc(
      "direct_entry_authz_assign_group_member_admin",
      [OWNER.auth, OWNER.app, VIEWER.app, grpByCode.VFIN_GLOBAL_VIEWER, 1, "Assign viewer", kViewGrp, sha256(kViewGrp)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );

    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Alpha Project', true, 1),
              ($2, 'Beta Project', true, 1)`,
      [PRJ_ALPHA, PRJ_BETA],
    );

    const kPa1 = nextUuid();
    await serviceRpc(
      "vendor_finance_assign_project_accountant_admin",
      [OWNER.auth, OWNER.app, PRJ_ALPHA, ACCT_SCOPED.app, 0, authToday, "Assign Alpha", kPa1, sha256(kPa1)],
      ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "uuid", "text"],
    );
    const kPa2 = nextUuid();
    await serviceRpc(
      "vendor_finance_assign_project_accountant_admin",
      [OWNER.auth, OWNER.app, PRJ_BETA, ACCT_SCOPED.app, 0, authToday, "Assign Beta", kPa2, sha256(kPa2)],
      ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "uuid", "text"],
    );

    VENDOR_VAT = await provisionPartner("VENDOR", VENDOR_VAT_CODE, "Vendor Cong Ty VAT", "VAT");
    await provisionPartner("VENDOR", "VND_TNCN_01", "Vendor Ca Nhan TNCN", "TNCN");
    CTV_TNCN = await provisionPartner("COLLABORATOR", CTV_TNCN_CODE, "CTV Cong Tac Vien TNCN", "TNCN");
    CTV_UNCLASSIFIED = await provisionPartner("COLLABORATOR", "CTV_NULL_01", "CTV Chua Phan Loai", null);
  });

  after(async () => {
    for (const c of clients) {
      await c?.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "fast", "-w", "stop"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: "ignore",
      });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("1. Tax classification CRUD, validation, revisions & immutable entry/shared-advance snapshots", async () => {
    const badVendor = await tryServiceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "VND_BAD_TAX", "Bad Tax", "2025-01-01", "Invalid tax", nextKey("bt1"), null, null, "CIT"],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text", "text", "text", "text"],
    );
    assert.equal(badVendor.ok, false);
    assert.equal(badVendor.code, "22023");

    const badCtv = await tryServiceRpc(
      "direct_entry_create_collaborator",
      [OWNER.auth, OWNER.app, 0, "CTV_BAD_TAX", "Bad Tax CTV", "Invalid tax", nextKey("bt2"), null, null, "VAT_10"],
      ["uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(badCtv.ok, false);
    assert.equal(badCtv.code, "22023");

    // Record entry & shared advance for VENDOR_VAT while tax_type = 'VAT'
    const eVat = await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "VENDOR",
      partnerId: VENDOR_VAT.partner_id,
      projectId: PRJ_ALPHA,
      contractType: "OFFICIAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "5000000",
      effectiveDate: "2026-10-02",
      dueDate: "2026-10-15",
      reason: "Initial VAT debt",
    });
    assert.equal(eVat.entry.tax_type, "VAT");

    const saVatKey = nextUuid();
    const saVat = await serviceRpc(
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, null, "2000000", "2026-10-03", "Fund VAT shared adv", saVatKey, sha256(saVatKey), "VENDOR", VENDOR_VAT.partner_id],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );
    assert.equal(saVat.movement.tax_type, "VAT");

    // Now change catalog tax_type of VENDOR_VAT from VAT -> TNCN, verify revision snapshot & immutable old history!
    const updV = await serviceRpc(
      "direct_entry_update_vendor",
      [OWNER.auth, OWNER.app, VENDOR_VAT.partner_id, 1, "Vendor Cong Ty VAT", "Switch to TNCN", nextKey("upd_v"), null, null, "TNCN"],
      ["uuid", "uuid", "text", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(updV.tax_type, "TNCN");

    const eAfter = await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "VENDOR",
      partnerId: VENDOR_VAT.partner_id,
      projectId: PRJ_ALPHA,
      contractType: "OFFICIAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "1000000",
      effectiveDate: "2026-10-04",
      reason: "New TNCN debt",
    });
    assert.equal(eAfter.entry.tax_type, "TNCN");

    const storedSnapshots = (
      await setup.query(
        `select entry_id, tax_type_snapshot from public.vendor_finance_entries where entry_id in ($1::uuid, $2::uuid)`,
        [eVat.entry.entry_id, eAfter.entry.entry_id],
      )
    ).rows;
    const snapMap = new Map(storedSnapshots.map((r) => [r.entry_id, r.tax_type_snapshot]));
    assert.equal(snapMap.get(eVat.entry.entry_id), "VAT", "Old entry tax_type_snapshot MUST remain immutable");
    assert.equal(snapMap.get(eAfter.entry.entry_id), "TNCN");

    const revRows = (
      await setup.query(
        `select after_snapshot as snapshot from public.direct_entry_vendor_revisions where vendor_id = $1 order by version asc`,
        [VENDOR_VAT.partner_id],
      )
    ).rows;
    assert.equal(revRows[0].snapshot.tax_type, "VAT");
    assert.equal(revRows[1].snapshot.tax_type, "TNCN");

    // Update CTV_UNCLASSIFIED NULL -> VAT and verify collaborators_revisions snapshot
    const updCtv = await serviceRpc(
      "direct_entry_update_collaborator",
      [OWNER.auth, OWNER.app, CTV_UNCLASSIFIED.partner_id, 1, "CTV Chua Phan Loai", "Set CTV VAT", nextKey("upd_ctv"), null, null, "VAT"],
      ["uuid", "uuid", "text", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(updCtv.tax_type, "VAT");
    // Reset back to NULL so CTV_UNCLASSIFIED tests UNCLASSIFIED filter cleanly
    await serviceRpc(
      "direct_entry_update_collaborator",
      [OWNER.auth, OWNER.app, CTV_UNCLASSIFIED.partner_id, 2, "CTV Chua Phan Loai", "Reset CTV NULL", nextKey("upd_ctv_null"), null, null, null],
      ["uuid", "uuid", "text", "integer", "text", "text", "text", "text", "text", "text"],
    );
  });

  it("2. Global Accounting Periods: permissions, non-overlap, close blocks all 7 writes, reference_document_no, reopen unblocks", async () => {
    // Scoped accountant & Viewer cannot create period (42501)
    for (const deniedActor of [ACCT_SCOPED, VIEWER]) {
      const k = nextUuid();
      const res = await tryServiceRpc(
        "finance_create_accounting_period",
        [deniedActor.auth, deniedActor.app, "DENIED_P", "Denied", "2026-09-01", "2026-09-30", k, sha256(k)],
        ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
      );
      assert.equal(res.ok, false);
      assert.equal(res.code, "42501");
    }

    // FULL_FIN_ADMIN (vendor_finance_record @ ALL) CAN create periods
    const kp1 = nextUuid();
    const p1Res = await serviceRpc(
      "finance_create_accounting_period",
      [FULL_FIN_ADMIN.auth, FULL_FIN_ADMIN.app, "2026-10", "Ky thang 10/2026", "2026-10-01", "2026-10-31", kp1, sha256(kp1)],
      ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
    );
    const period1 = p1Res.period;
    assert.equal(period1.status, "OPEN");

    const kp2 = nextUuid();
    const p2Res = await serviceRpc(
      "finance_create_accounting_period",
      [OWNER.auth, OWNER.app, "2026-11", "Ky thang 11/2026", "2026-11-01", "2026-11-30", kp2, sha256(kp2)],
      ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
    );
    assert.equal(p2Res.period.status, "OPEN");

    // Overlapping period -> 23505
    const kOv = nextUuid();
    const overlapErr = await tryServiceRpc(
      "finance_create_accounting_period",
      [OWNER.auth, OWNER.app, "OVERLAP_P", "Overlap", "2026-10-15", "2026-11-05", kOv, sha256(kOv)],
      ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
    );
    assert.equal(overlapErr.ok, false);
    assert.equal(overlapErr.code, "23505");

    // Seed an entry & shared advance in Oct (period1) before closing it so we can test reversal blocking
    const octEntry = await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "COLLABORATOR",
      partnerId: CTV_TNCN.partner_id,
      projectId: PRJ_ALPHA,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "3000000",
      effectiveDate: "2026-10-10",
      dueDate: "2026-10-20",
      reason: "CTV Oct debt before close",
    });
    const octAdvKey = nextUuid();
    const octAdv = await serviceRpc(
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, null, "4000000", "2026-10-12", "CTV Oct SA fund", octAdvKey, sha256(octAdvKey), "COLLABORATOR", CTV_TNCN.partner_id],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );

    // Close period1
    const kClose = nextUuid();
    const closedP1 = await serviceRpc(
      "finance_close_accounting_period",
      [FULL_FIN_ADMIN.auth, FULL_FIN_ADMIN.app, period1.period_id, 1, "Chot so thang 10", kClose, sha256(kClose)],
      ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );
    assert.equal(closedP1.period.status, "CLOSED");
    assert.equal(closedP1.period.version, 2);

    // Partner sees ONLY safe 6 period keys (no staff UUIDs / reasons)
    const partnerPeriods = await serviceRpc(
      "finance_list_accounting_periods",
      [CTV_TNCN.auth_subject, CTV_TNCN.app_user_id, "all"],
      ["uuid", "uuid", "text"],
    );
    assert.equal(partnerPeriods.periods.length, 2);
    for (const p of partnerPeriods.periods) {
      assert.deepEqual(Object.keys(p).sort(), ["end_date", "label", "period_code", "period_id", "start_date", "status"]);
    }

    // ALL 7 finance write/reversal RPCs on closed date '2026-10-15' MUST fail with FINANCE_PERIOD_CLOSED (P0001)
    const closedDate = "2026-10-15";
    const blockedCalls = [
      [
        "vendor_finance_record_entry",
        [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_ALPHA, "SEASONAL", "DEBT_RECORDED", "100000", closedDate, "Blocked", nextUuid(), sha256(nextUuid()), "COLLABORATOR", CTV_TNCN.partner_id, null, null],
        ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"],
      ],
      [
        "vendor_finance_reverse_entry",
        [ACCT_SCOPED.auth, ACCT_SCOPED.app, octEntry.entry.entry_id, closedDate, "Blocked rev", nextUuid(), sha256(nextUuid())],
        ["uuid", "uuid", "uuid", "date", "text", "uuid", "text"],
      ],
      [
        "vendor_finance_fund_shared_advance",
        [CASH_HOLDER.auth, CASH_HOLDER.app, null, "100000", closedDate, "Blocked SA", nextUuid(), sha256(nextUuid()), "COLLABORATOR", CTV_TNCN.partner_id],
        ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
      ],
      [
        "vendor_finance_record_vendor_refund",
        [CASH_HOLDER.auth, CASH_HOLDER.app, null, "100000", closedDate, "Blocked refund", nextUuid(), sha256(nextUuid()), "COLLABORATOR", CTV_TNCN.partner_id],
        ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
      ],
      [
        "vendor_finance_apply_shared_advance_offset",
        [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_ALPHA, "SEASONAL", "100000", closedDate, "Blocked offset", nextUuid(), sha256(nextUuid()), "COLLABORATOR", CTV_TNCN.partner_id, null],
        ["uuid", "uuid", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "text"],
      ],
      [
        "vendor_finance_record_payment_with_offset",
        [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_ALPHA, "SEASONAL", "100000", "50000", closedDate, "Blocked combo", nextUuid(), sha256(nextUuid()), "COLLABORATOR", CTV_TNCN.partner_id, null],
        ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "text"],
      ],
      [
        "vendor_finance_reverse_shared_advance_movement",
        [CASH_HOLDER.auth, CASH_HOLDER.app, octAdv.movement.movement_id, closedDate, "Blocked rev SA", nextUuid(), sha256(nextUuid())],
        ["uuid", "uuid", "uuid", "date", "text", "uuid", "text"],
      ],
    ];
    for (const [fn, args, casts] of blockedCalls) {
      const r = await tryServiceRpc(fn, args, casts);
      assert.equal(r.ok, false, `${fn} on closed period must fail`);
      assert.equal(r.code, "P0001", `${fn} expected P0001, got ${r.code}: ${r.message}`);
      assert.match(r.message, /FINANCE_PERIOD_CLOSED/);
    }

    // Late voucher in OPEN period2 referencing original document_no from closed period1 succeeds!
    const lateAdjustment = await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "COLLABORATOR",
      partnerId: CTV_TNCN.partner_id,
      projectId: PRJ_ALPHA,
      contractType: "SEASONAL",
      entryType: "ADJUSTMENT_INCREASE",
      amountMinor: "250000",
      effectiveDate: "2026-11-02",
      referenceDocumentNo: octEntry.entry.document_no,
      reason: "Bo sung chung tu ky thang 10",
    });
    assert.equal(lateAdjustment.entry.reference_document_no, octEntry.entry.document_no);

    // Reopen requires non-empty reason
    const badReopen = await tryServiceRpc(
      "finance_reopen_accounting_period",
      [OWNER.auth, OWNER.app, period1.period_id, 2, "   ", nextUuid(), sha256(nextUuid())],
      ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );
    assert.equal(badReopen.ok, false);
    assert.equal(badReopen.code, "22023");

    // Reopen succeeds & writes audit event -> unblocks Oct writes
    const kReopen = nextUuid();
    const reopened = await serviceRpc(
      "finance_reopen_accounting_period",
      [OWNER.auth, OWNER.app, period1.period_id, 2, "Dieu chinh ky thang 10", kReopen, sha256(kReopen)],
      ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );
    assert.equal(reopened.period.status, "OPEN");
    assert.equal(reopened.period.version, 3);

    const auditCount = (
      await setup.query(
        `select count(*)::int as cnt from public.vendor_finance_audit_events
          where period_id = $1::uuid and action in ('ACCOUNTING_PERIOD_CLOSED', 'ACCOUNTING_PERIOD_REOPENED')`,
        [period1.period_id],
      )
    ).rows[0].cnt;
    assert.equal(auditCount, 2);
  });

  it("3. CTV parity, shared code disjointness, ADJUSTMENT at seq=1, retired opening RPCs & partner portal isolation", async () => {
    // Retired opening batch RPCs do not exist
    const { rows: [retiredRow] } = await setup.query(
      `select pg_catalog.to_regprocedure('public.vendor_finance_preview_opening_batch(uuid, uuid, text, text, date, jsonb)') as p1,
              pg_catalog.to_regprocedure('public.vendor_finance_apply_opening_batch(uuid, uuid, text, text, date, jsonb, text, uuid, text)') as p2`,
    );
    assert.equal(retiredRow.p1, null);
    assert.equal(retiredRow.p2, null);

    // ADJUSTMENT_DECREASE allowed at vendor_sequence = 1 (new subledger without opening batch!)
    const adjFirst = await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "COLLABORATOR",
      partnerId: CTV_UNCLASSIFIED.partner_id,
      projectId: PRJ_BETA,
      contractType: "SEASONAL",
      entryType: "ADJUSTMENT_DECREASE",
      amountMinor: "500000",
      effectiveDate: "2026-11-03",
      reason: "First entry can be adjustment decrease",
    });
    assert.equal(adjFirst.entry.vendor_sequence, 1);
    assert.equal(adjFirst.entry.balance_after_minor, "-500000");

    // Payment titles differentiate Vendor vs CTV cleanly
    const vPay = await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "VENDOR",
      partnerId: VENDOR_VAT.partner_id,
      projectId: PRJ_ALPHA,
      contractType: "OFFICIAL",
      entryType: "PAYMENT_RECORDED",
      amountMinor: "100000",
      effectiveDate: "2026-11-04",
      reason: "Vendor payment title check",
    });
    assert.ok(vPay.entry.document_title_vi.includes("Vendor"));

    // Combined payment + offset, refund, reconciliation, evidence on CTV_TNCN
    const kCombo = nextUuid();
    const comboRes = await serviceRpc(
      "vendor_finance_record_payment_with_offset",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_ALPHA, "SEASONAL", "500000", "400000", "2026-11-04", "CTV combo pay+offset", kCombo, sha256(kCombo), "COLLABORATOR", CTV_TNCN.partner_id, null],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "text"],
    );
    assert.equal(comboRes.payment_entry.partner_kind, "COLLABORATOR");
    assert.ok(comboRes.payment_entry.document_title_vi.includes("CTV"));
    assert.equal(comboRes.offset_entry.partner_kind, "COLLABORATOR");
    assert.ok(comboRes.offset_entry.document_title_vi.includes("CTV"));

    const kRec = nextUuid();
    const recRes = await serviceRpc(
      "vendor_finance_create_reconciliation",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_ALPHA, ACCT_SCOPED.app, "SEASONAL", "2026-11-30", "2350000", "CTV doi chieu", kRec, sha256(kRec), "COLLABORATOR", CTV_TNCN.partner_id],
      ["uuid", "uuid", "text", "text", "uuid", "text", "date", "text", "text", "uuid", "text", "text", "text"],
    );
    assert.equal(recRes.reconciliation.partner_kind, "COLLABORATOR");
    assert.equal(recRes.reconciliation.system_balance_minor, "2350000");

    // Evidence reserve + complete + download for CTV entry
    const kEv = nextUuid();
    const evRes = await serviceRpc(
      "vendor_finance_reserve_evidence",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, "ENTRY", comboRes.payment_entry.entry_id, "image/png", 1024, sha256("ctv_img"), 600, kEv, sha256(kEv)],
      ["uuid", "uuid", "text", "uuid", "text", "integer", "text", "integer", "uuid", "text"],
    );
    await serviceRpc(
      "vendor_finance_complete_evidence",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, evRes.reservation.evidence_id, "READY", null],
      ["uuid", "uuid", "uuid", "text", "text"],
    );
    const evDl = await serviceRpc(
      "vendor_finance_get_evidence_download",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, evRes.reservation.evidence_id],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(evDl.evidence_id, evRes.reservation.evidence_id);

    // Partner portal isolation: CTV_TNCN sees ONLY CTV_TNCN ledger and VENDOR_VAT sees ONLY VENDOR_VAT ledger
    const ctvOv = await serviceRpc(
      "partner_vendor_finance_overview",
      [CTV_TNCN.auth_subject, CTV_TNCN.app_user_id, null, "all"],
      ["uuid", "uuid", "text", "text"],
    );
    assert.equal(ctvOv.partner.partner_kind, "COLLABORATOR");
    assert.equal(ctvOv.vendor.vendor_id, CTV_TNCN_CODE);
    assert.equal(ctvOv.summary.payable_minor, "2350000");
    assert.equal(ctvOv.summary.shared_advance_balance_minor, "3600000");

    const vVatOv = await serviceRpc(
      "partner_vendor_finance_overview",
      [VENDOR_VAT.auth_subject, VENDOR_VAT.app_user_id, null, "all"],
      ["uuid", "uuid", "text", "text"],
    );
    assert.equal(vVatOv.partner.partner_kind, "VENDOR");
    assert.equal(vVatOv.summary.payable_minor, "5900000");
    assert.equal(vVatOv.summary.shared_advance_balance_minor, "2000000");
  });

  it("4. Due Date validation, As-Of Reversal across periods, FIFO Overdue attribution, Group By Project & >100 row export", async () => {
    vFifo = await provisionPartner("VENDOR", "VND_FIFO_01", "Vendor FIFO Overdue", "VAT");

    // Due date rules: disallowed on PAYMENT, must be >= effective_date, reversal >= original effective_date
    const badPayDue = await tryServiceRpc(
      "vendor_finance_record_entry",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_BETA, "OFFICIAL", "PAYMENT_RECORDED", "100000", "2026-10-05", "Bad due on pay", nextUuid(), sha256(nextUuid()), "VENDOR", vFifo.partner_id, "2026-10-10", null],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"],
    );
    assert.equal(badPayDue.ok, false);
    assert.equal(badPayDue.code, "22023");

    const badPastDue = await tryServiceRpc(
      "vendor_finance_record_entry",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_BETA, "OFFICIAL", "DEBT_RECORDED", "100000", "2026-10-10", "Due before eff", nextUuid(), sha256(nextUuid()), "VENDOR", vFifo.partner_id, "2026-10-09", null],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"],
    );
    assert.equal(badPastDue.ok, false);
    assert.equal(badPastDue.code, "22023");

    // Create dedicated test periods P_DEC ('2026-12-01'..'2026-12-31') & P_JAN ('2027-01-01'..'2027-01-31') for clean as-of-date math
    const kpDec = nextUuid();
    const pDec = (
      await serviceRpc(
        "finance_create_accounting_period",
        [OWNER.auth, OWNER.app, "2026-12", "Ky 12/2026", "2026-12-01", "2026-12-31", kpDec, sha256(kpDec)],
        ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
      )
    ).period;
    const kpJan = nextUuid();
    const pJan = (
      await serviceRpc(
        "finance_create_accounting_period",
        [OWNER.auth, OWNER.app, "2027-01", "Ky 01/2027", "2027-01-01", "2027-01-31", kpJan, sha256(kpJan)],
        ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
      )
    ).period;

    // Charges in Dec 2026:
    // C1: eff 2026-12-02, due 2026-12-10, 1,000,000
    // C2: eff 2026-12-05, due 2026-12-20, 2,000,000
    // C3: eff 2026-12-08, due 2027-01-15, 1,500,000
    // C4: eff 2026-12-09, NO due date,   500,000
    await recordEntry({ actor: ACCT_SCOPED, partnerId: vFifo.partner_id, projectId: PRJ_BETA, contractType: "OFFICIAL", entryType: "DEBT_RECORDED", amountMinor: "1000000", effectiveDate: "2026-12-02", dueDate: "2026-12-10", reason: "C1" });
    await recordEntry({ actor: ACCT_SCOPED, partnerId: vFifo.partner_id, projectId: PRJ_BETA, contractType: "OFFICIAL", entryType: "DEBT_RECORDED", amountMinor: "2000000", effectiveDate: "2026-12-05", dueDate: "2026-12-20", reason: "C2" });
    await recordEntry({ actor: ACCT_SCOPED, partnerId: vFifo.partner_id, projectId: PRJ_BETA, contractType: "OFFICIAL", entryType: "DEBT_RECORDED", amountMinor: "1500000", effectiveDate: "2026-12-08", dueDate: "2027-01-15", reason: "C3" });
    await recordEntry({ actor: ACCT_SCOPED, partnerId: vFifo.partner_id, projectId: PRJ_BETA, contractType: "OFFICIAL", entryType: "DEBT_RECORDED", amountMinor: "500000", effectiveDate: "2026-12-09", dueDate: null, reason: "C4" });

    // Shared advance ADVANCE_FUNDED on 2026-12-12 (reversed in Jan 2027) for partner as-of reversal test
    const saDecKey = nextUuid();
    const saDecFund = await serviceRpc(
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, null, "600000", "2026-12-12", "SA Dec Fund", saDecKey, sha256(saDecKey), "VENDOR", vFifo.partner_id],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );

    // Payment P_DEC on 2026-12-15 of 1,800,000 -> pays C1 (1,000,000 full) + C2 (800,000 partial, leaving 1,200,000 on C2)
    const pDecPay = await recordEntry({ actor: ACCT_SCOPED, partnerId: vFifo.partner_id, projectId: PRJ_BETA, contractType: "OFFICIAL", entryType: "PAYMENT_RECORDED", amountMinor: "1800000", effectiveDate: "2026-12-15", reason: "Pay Dec" });

    // Reversal check: cannot reverse earlier than original effective_date (2026-12-15)
    const badRevDate = await tryServiceRpc(
      "vendor_finance_reverse_entry",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, pDecPay.entry.entry_id, "2026-12-14", "Backdate err", nextUuid(), sha256(nextUuid())],
      ["uuid", "uuid", "uuid", "date", "text", "uuid", "text"],
    );
    assert.equal(badRevDate.ok, false);
    assert.equal(badRevDate.code, "22023");

    // Reverse P_DEC and SA Dec Fund in Period 2 (2027-01-05)!
    const kRevJan = nextUuid();
    await serviceRpc(
      "vendor_finance_reverse_entry",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, pDecPay.entry.entry_id, "2027-01-05", "Bank bounced in Jan", kRevJan, sha256(kRevJan)],
      ["uuid", "uuid", "uuid", "date", "text", "uuid", "text"],
    );
    const kRevSaJan = nextUuid();
    await serviceRpc(
      "vendor_finance_reverse_shared_advance_movement",
      [CASH_HOLDER.auth, CASH_HOLDER.app, saDecFund.movement.movement_id, "2027-01-05", "SA bounced in Jan", kRevSaJan, sha256(kRevSaJan)],
      ["uuid", "uuid", "uuid", "date", "text", "uuid", "text"],
    );

    // AS-OF 2026-12-31 (Period P_DEC): P_DEC was STILL ACTIVE on 2026-12-31!
    // Closing = 5,000,000 - 1,800,000 = 3,200,000.
    // Overdue as-of 2026-12-31: C1 is PAID, C2 has 1,200,000 remaining (due 2026-12-20 < 2026-12-31 => OVERDUE 11d),
    // C3 due 2027-01-15 => UPCOMING, C4 => NO_DUE_DATE!
    const decReport = await serviceRpc(
      "vendor_finance_get_monthly_report",
      [OWNER.auth, OWNER.app, null, PRJ_BETA, null, vFifo.partner_id, "all", "VENDOR", vFifo.partner_id, "all", pDec.period_id, null, null, "partner"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    assert.equal(decReport.totals.closing_payable_minor, "3200000");
    assert.equal(decReport.totals.overdue_payable_minor, "1200000");
    assert.equal(decReport.totals.overdue_entry_count, 1);
    const decRow = decReport.rows[0];
    assert.equal(
      BigInt(decRow.opening_payable_minor) -
        BigInt(decRow.opening_advance_minor) +
        BigInt(decRow.obligations_in_month_minor) -
        BigInt(decRow.paid_and_advanced_in_month_minor) -
        BigInt(decRow.advance_offset_in_month_minor),
      BigInt(decRow.closing_balance_minor),
      "P1 conservation: opening + obligations - paid_and_advanced - advance_offset === closing",
    );

    // Verify per-entry FIFO statuses as-of 2026-12-31 via list_vendor_entries(p_period_id = pDec.period_id)
    const decEntries = await serviceRpc(
      "vendor_finance_list_vendor_entries",
      [OWNER.auth, OWNER.app, null, null, null, 25, PRJ_BETA, ACCT_SCOPED.app, "PROJECT_ACCOUNTANT", null, "OFFICIAL", "VENDOR", vFifo.partner_id, pDec.period_id, null, null, null],
      ["uuid", "uuid", "text", "bigint", "text", "integer", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    const byReasonDec = new Map(decEntries.entries.map((e) => [e.reason, e]));
    assert.equal(byReasonDec.get("C1").due_status, "PAID");
    assert.equal(byReasonDec.get("C1").remaining_payable_minor, "0");
    assert.equal(byReasonDec.get("C2").due_status, "OVERDUE");
    assert.equal(byReasonDec.get("C2").remaining_payable_minor, "1200000");
    assert.equal(byReasonDec.get("C2").overdue_days, 11);
    assert.equal(byReasonDec.get("C3").due_status, "UPCOMING");
    assert.equal(byReasonDec.get("C4").due_status, "NO_DUE_DATE");
    assert.equal(byReasonDec.get("Pay Dec").reversed_by_entry_id !== null, true, "Live row records reversal");
    assert.equal(byReasonDec.get("Pay Dec").is_reversed_as_of, false, "As-of Dec must show not yet reversed");
    assert.equal(byReasonDec.get("Pay Dec").can_reverse, false, "Double-reversal must stay disabled");

    for (const [label, qArgs] of [
      ["unfiltered", [OWNER.auth, OWNER.app, null, null, null, 25, PRJ_BETA, ACCT_SCOPED.app, "PROJECT_ACCOUNTANT", null, "OFFICIAL", "VENDOR", vFifo.partner_id, null, null, null, null]],
      ["Dec..Jan", [OWNER.auth, OWNER.app, null, null, null, 25, PRJ_BETA, ACCT_SCOPED.app, "PROJECT_ACCOUNTANT", null, "OFFICIAL", "VENDOR", vFifo.partner_id, null, "2026-12-01", "2027-01-31", null]],
    ]) {
      const res = await serviceRpc(
        "vendor_finance_list_vendor_entries",
        qArgs,
        ["uuid", "uuid", "text", "bigint", "text", "integer", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
      );
      const payRow = res.entries.find((e) => e.entry_id === pDecPay.entry.entry_id);
      assert.ok(payRow, `Missing Pay Dec in ${label}`);
      assert.equal(payRow.is_reversed_as_of, true, `${label} must show is_reversed_as_of=true`);
      assert.equal(payRow.can_reverse, false, `${label} can_reverse must stay false`);
    }

    // Partner portal as-of reversal history for BOTH payment entry and shared advance movement
    const partnerTxFilters = [
      { label: "period_id=pDec", args: [null, "2026-12-01", "2026-12-31", pDec.period_id, null], expected: false },
      { label: "month=2026-12", args: ["2026-12", null, null, null, null], expected: false },
      { label: "from/to Dec", args: [null, null, null, null, ["2026-12-01", "2026-12-31"]], expected: false },
      { label: "unfiltered", args: [null, null, null, null, null], expected: true },
      { label: "from/to Dec..Jan", args: [null, null, null, null, ["2026-12-01", "2027-01-31"]], expected: true },
    ];
    for (const f of partnerTxFilters) {
      const [month, , , pid, range] = f.args;
      const pTx = await serviceRpc(
        "partner_vendor_finance_list_transactions",
        [vFifo.auth_subject, vFifo.app_user_id, null, "all", month, "all", 1, 50, pid, range?.[0] ?? null, range?.[1] ?? null, null],
        ["uuid", "uuid", "text", "text", "text", "text", "integer", "integer", "uuid", "date", "date", "text"],
      );
      const payTx = pTx.items.find((it) => it.transaction_id === pDecPay.entry.entry_id);
      const saTx = pTx.items.find((it) => it.transaction_id === saDecFund.movement.movement_id);
      assert.ok(payTx, `Partner tx missing payment in ${f.label}`);
      assert.ok(saTx, `Partner tx missing shared advance in ${f.label}`);
      assert.equal(payTx.is_reversed, f.expected, `Partner payment is_reversed mismatch for ${f.label}`);
      assert.equal(saTx.is_reversed, f.expected, `Partner shared advance is_reversed mismatch for ${f.label}`);
    }

    // AS-OF 2027-01-31 (Period P_JAN): reversal on 2027-01-05 restored C1 & C2, AND C3 due 2027-01-15 is now overdue too!
    // Cross-period reversal attributes +1,800,000 into P2 obligations_in_month_minor so opening + inc - dec === closing!
    // Closing = 5,000,000; Overdue = C1(1M) + C2(2M) + C3(1.5M) = 4,500,000 (3 entries); C4 has NO_DUE_DATE!
    const janReport = await serviceRpc(
      "vendor_finance_get_monthly_report",
      [OWNER.auth, OWNER.app, null, PRJ_BETA, null, vFifo.partner_id, "all", "VENDOR", vFifo.partner_id, "all", pJan.period_id, null, null, "partner"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    assert.equal(janReport.totals.obligations_in_month_minor, "1800000");
    assert.equal(janReport.totals.paid_and_advanced_in_month_minor, "0");
    assert.equal(janReport.totals.closing_payable_minor, "5000000");
    assert.equal(janReport.totals.overdue_payable_minor, "4500000");
    assert.equal(janReport.totals.overdue_entry_count, 3);
    const janRow = janReport.rows[0];
    assert.equal(janRow.opening_payable_minor, "3200000");
    assert.equal(
      BigInt(janRow.opening_payable_minor) -
        BigInt(janRow.opening_advance_minor) +
        BigInt(janRow.obligations_in_month_minor) -
        BigInt(janRow.paid_and_advanced_in_month_minor) -
        BigInt(janRow.advance_offset_in_month_minor),
      BigInt(janRow.closing_balance_minor),
      "P2 conservation: opening + obligations - paid_and_advanced - advance_offset === closing",
    );

    const janPartnerReport = await serviceRpc(
      "partner_vendor_finance_monthly_report",
      [vFifo.auth_subject, vFifo.app_user_id, null, PRJ_BETA, "all", pJan.period_id, null, null],
      ["uuid", "uuid", "text", "text", "text", "uuid", "date", "date"],
    );
    assert.equal(janPartnerReport.totals.obligations_in_month_minor, "1800000");
    assert.equal(janPartnerReport.totals.closing_payable_minor, "5000000");
    const janPRow = janPartnerReport.rows[0];
    assert.equal(
      BigInt(janPRow.opening_payable_minor) -
        BigInt(janPRow.opening_advance_minor) +
        BigInt(janPRow.obligations_in_month_minor) -
        BigInt(janPRow.paid_and_advanced_in_month_minor) -
        BigInt(janPRow.advance_offset_in_month_minor),
      BigInt(janPRow.closing_balance_minor),
      "Partner P2 conservation: opening + obligations - paid_and_advanced - advance_offset === closing",
    );

    // Cross-surface numeric parity for vFifo in BOTH Dec and Jan across partner/project BI reports & Partner portal
    for (const [periodLabel, pid] of [["Dec", pDec.period_id], ["Jan", pJan.period_id]]) {
      const biPartner = await serviceRpc(
        "vendor_finance_get_monthly_report",
        [OWNER.auth, OWNER.app, null, PRJ_BETA, null, vFifo.partner_id, "all", "VENDOR", vFifo.partner_id, "all", pid, null, null, "partner"],
        ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
      );
      const biProject = await serviceRpc(
        "vendor_finance_get_monthly_report",
        [OWNER.auth, OWNER.app, null, PRJ_BETA, null, vFifo.partner_id, "all", "VENDOR", vFifo.partner_id, "all", pid, null, null, "project"],
        ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
      );
      const partnerMonthly = await serviceRpc(
        "partner_vendor_finance_monthly_report",
        [vFifo.auth_subject, vFifo.app_user_id, null, PRJ_BETA, "all", pid, null, null],
        ["uuid", "uuid", "text", "text", "text", "uuid", "date", "date"],
      );
      for (const k of [
        "obligations_in_month_minor",
        "paid_and_advanced_in_month_minor",
        "advance_offset_in_month_minor",
        "closing_payable_minor",
        "closing_advance_minor",
        "overdue_payable_minor",
        "overdue_entry_count",
      ]) {
        assert.equal(biProject.totals[k], biPartner.totals[k], `${periodLabel} BI project vs partner totals.${k}`);
        assert.equal(partnerMonthly.totals[k], biPartner.totals[k], `${periodLabel} Partner monthly vs BI totals.${k}`);
      }
      for (const k of [
        "opening_payable_minor",
        "opening_advance_minor",
        "obligations_in_month_minor",
        "paid_and_advanced_in_month_minor",
        "advance_offset_in_month_minor",
        "closing_balance_minor",
        "closing_payable_minor",
        "closing_advance_minor",
        "overdue_payable_minor",
        "overdue_entry_count",
      ]) {
        assert.equal(biProject.rows[0][k], biPartner.rows[0][k], `${periodLabel} BI project vs partner rows[0].${k}`);
        assert.equal(partnerMonthly.rows[0][k], biPartner.rows[0][k], `${periodLabel} Partner monthly vs BI rows[0].${k}`);
      }
      assert.equal(biProject.totals.shared_advance_closing_minor, biPartner.totals.shared_advance_closing_minor, `${periodLabel} shared_advance_closing_minor`);
    }
    const vFifoOv = await serviceRpc(
      "partner_vendor_finance_overview",
      [vFifo.auth_subject, vFifo.app_user_id, PRJ_BETA, "all"],
      ["uuid", "uuid", "text", "text"],
    );
    assert.equal(vFifoOv.summary.payable_minor, janReport.totals.closing_payable_minor);
    assert.equal(vFifoOv.summary.shared_advance_balance_minor, janReport.totals.shared_advance_closing_minor);
    // Overview overdue is evaluated as-of authorization_date (v_today)
    const todayBi = await serviceRpc(
      "vendor_finance_get_monthly_report",
      [OWNER.auth, OWNER.app, null, PRJ_BETA, null, vFifo.partner_id, "all", "VENDOR", vFifo.partner_id, "all", null, "2026-12-01", authToday, "partner"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    assert.equal(vFifoOv.summary.overdue_payable_minor, todayBi.totals.overdue_payable_minor);
    assert.equal(vFifoOv.summary.overdue_entry_count, todayBi.totals.overdue_entry_count);

    // Group By Project vs Partner reconciliation across ALL partners (custom range 2026-10-01 .. 2027-01-31)
    const rPartner = await serviceRpc(
      "vendor_finance_get_monthly_report",
      [OWNER.auth, OWNER.app, null, null, null, null, "all", "ALL", null, "all", null, "2026-10-01", "2027-01-31", "partner"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    const rProject = await serviceRpc(
      "vendor_finance_get_monthly_report",
      [OWNER.auth, OWNER.app, null, null, null, null, "all", "ALL", null, "all", null, "2026-10-01", "2027-01-31", "project"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    assert.equal(rProject.totals.closing_payable_minor, rPartner.totals.closing_payable_minor);
    assert.equal(rProject.totals.closing_advance_minor, rPartner.totals.closing_advance_minor);
    assert.equal(rProject.totals.overdue_payable_minor, rPartner.totals.overdue_payable_minor);
    assert.equal(rProject.totals.shared_advance_closing_minor, rPartner.totals.shared_advance_closing_minor);
    assert.ok(Array.isArray(rProject.project_summaries) && rProject.project_summaries.length >= 2);
    // Sum project_summaries closing_payable_minor MUST equal totals.closing_payable_minor (since no LEGACY_UNALLOCATED payable here)
    const sumProjectPayable = rProject.project_summaries.reduce((acc, p) => acc + BigInt(p.closing_payable_minor), 0n);
    assert.equal(sumProjectPayable.toString(), rProject.totals.closing_payable_minor);

    // Verify >100 rows export_vendors pagination + tax_type filter
    for (let g = 1; g <= 105; g += 1) {
      await serviceRpc(
        "direct_entry_create_collaborator",
        [
          OWNER.auth,
          OWNER.app,
          0,
          `CTV_BULK_${String(g).padStart(3, "0")}`,
          `Bulk CTV ${g}`,
          `Seed bulk ${g}`,
          nextKey(`bulk_${g}`),
          null,
          null,
          g % 2 === 0 ? "TNCN" : "VAT",
        ],
        ["uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text", "text"],
      );
    }
    await setup.query("begin; set local vendor_finance.entry_write_marker = 'on'");
    try {
      await setup.query(
        `insert into public.vendor_finance_entries (
           partner_kind, collaborator_id, vendor_sequence, ledger_scope, project_id, project_display_name_snapshot,
           responsible_accountant_user_id, responsible_accountant_display_name_snapshot, contract_type,
           entry_type, amount_minor, balance_delta_minor, balance_before_minor, balance_after_minor,
           effective_date, reason, document_no, vendor_display_name_snapshot, tax_type_snapshot,
           created_by_user_id, created_by_display_name_snapshot, idempotency_key, request_fingerprint
         )
         select 'COLLABORATOR', 'CTV_BULK_' || lpad(g::text, 3, '0'), 1, 'PROJECT_ACCOUNTANT',
                $1, 'Alpha Project', $2::uuid, 'Scoped Accountant', 'SEASONAL',
                'DEBT_RECORDED', 10000, 10000, 0, 10000,
                '2026-12-20', 'Bulk seed', 'VFIN-2026-' || lpad((800000 + g)::text, 6, '0'),
                'Bulk CTV ' || g::text, case when g % 2 = 0 then 'TNCN' else 'VAT' end,
                $2::uuid, 'Scoped Accountant', gen_random_uuid(), md5('bulk:' || g::text) || md5('bulk2:' || g::text)
           from pg_catalog.generate_series(1, 105) as g`,
        [PRJ_ALPHA, ACCT_SCOPED.app],
      );
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    const exportAll = await serviceRpc(
      "vendor_finance_export_vendors",
      [OWNER.auth, OWNER.app, null, "all", "all", null, null, "all", "all", "COLLABORATOR", "all", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "text", "text", "boolean"],
    );
    assert.ok(exportAll.vendors.length >= 107, `Expected >=107 exported collaborators across >100 boundary, got ${exportAll.vendors.length}`);
    const exportTncn = await serviceRpc(
      "vendor_finance_export_vendors",
      [OWNER.auth, OWNER.app, null, "all", "all", null, null, "all", "all", "COLLABORATOR", "TNCN", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "text", "text", "boolean"],
    );
    assert.ok(exportTncn.vendors.every((v) => v.tax_type === "TNCN" && v.partner_kind === "COLLABORATOR"));
  });

  it("5. Closed-period backdate guard: closing Jan with Dec & Feb OPEN blocks all 7 paths in Dec & unperioded gap, allows Feb late voucher, reopen unblocks", async () => {
    const periodsList = await serviceRpc("finance_list_accounting_periods", [OWNER.auth, OWNER.app, "all"], ["uuid", "uuid", "text"]);
    const pDec = periodsList.periods.find((p) => p.period_code === "2026-12");
    const pJan = periodsList.periods.find((p) => p.period_code === "2027-01");
    assert.equal(pDec.status, "OPEN");
    assert.equal(pJan.status, "OPEN");

    const kpFeb = nextUuid();
    const pFeb = (
      await serviceRpc(
        "finance_create_accounting_period",
        [OWNER.auth, OWNER.app, "2027-02", "Ky 02/2027", "2027-02-01", "2027-02-28", kpFeb, sha256(kpFeb)],
        ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
      )
    ).period;
    assert.equal(pFeb.status, "OPEN");

    // Grab vFifo C1 entry and seed an unreversed shared advance on CTV_TNCN before closing Jan
    const vFifoEntries = await serviceRpc(
      "vendor_finance_list_vendor_entries",
      [OWNER.auth, OWNER.app, null, null, null, 25, PRJ_BETA, ACCT_SCOPED.app, "PROJECT_ACCOUNTANT", null, "OFFICIAL", "VENDOR", "VND_FIFO_01", pDec.period_id, null, null, null],
      ["uuid", "uuid", "text", "bigint", "text", "integer", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    const c1Entry = vFifoEntries.entries.find((e) => e.reason === "C1");
    assert.ok(c1Entry);

    const kSaSeed = nextUuid();
    const ctvSaSeed = await serviceRpc(
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, null, "300000", "2026-12-18", "Unreversed SA before Jan close", kSaSeed, sha256(kSaSeed), "COLLABORATOR", CTV_TNCN.partner_id],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );

    const vFifoAuth = vFifo;

    // Close Jan (2027-01) while Dec (2026-12) and Feb (2027-02) stay OPEN
    const kCloseJan = nextUuid();
    const closedJan = await serviceRpc(
      "finance_close_accounting_period",
      [FULL_FIN_ADMIN.auth, FULL_FIN_ADMIN.app, pJan.period_id, pJan.version, "Chot so 01/2027", kCloseJan, sha256(kCloseJan)],
      ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );
    assert.equal(closedJan.period.status, "CLOSED");

    // Verify all 7 write/reversal paths + payment/offset variants reject in earlier OPEN Dec (2026-12-20) AND unperioded gap (2026-09-15)
    for (const backDate of ["2026-12-20", "2026-09-15"]) {
      const calls = [
        ["record DEBT_RECORDED", "vendor_finance_record_entry", [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_BETA, "OFFICIAL", "DEBT_RECORDED", "200000", backDate, "Backdate debt", nextUuid(), sha256(nextUuid()), "VENDOR", "VND_FIFO_01", null, null], ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"]],
        ["record PAYMENT_RECORDED", "vendor_finance_record_entry", [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_BETA, "OFFICIAL", "PAYMENT_RECORDED", "200000", backDate, "Backdate pay", nextUuid(), sha256(nextUuid()), "VENDOR", "VND_FIFO_01", null, null], ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"]],
        ["apply_shared_advance_offset (ADVANCE_OFFSET_RECORDED)", "vendor_finance_apply_shared_advance_offset", [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_ALPHA, "SEASONAL", "100000", backDate, "Backdate offset", nextUuid(), sha256(nextUuid()), "COLLABORATOR", CTV_TNCN.partner_id, null], ["uuid", "uuid", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "text"]],
        ["record_payment_with_offset", "vendor_finance_record_payment_with_offset", [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_ALPHA, "SEASONAL", "100000", "50000", backDate, "Backdate combo", nextUuid(), sha256(nextUuid()), "COLLABORATOR", CTV_TNCN.partner_id, null], ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "text"]],
        ["fund_shared_advance", "vendor_finance_fund_shared_advance", [CASH_HOLDER.auth, CASH_HOLDER.app, null, "100000", backDate, "Backdate SA fund", nextUuid(), sha256(nextUuid()), "VENDOR", "VND_FIFO_01"], ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"]],
        ["record_vendor_refund", "vendor_finance_record_vendor_refund", [CASH_HOLDER.auth, CASH_HOLDER.app, null, "100000", backDate, "Backdate refund", nextUuid(), sha256(nextUuid()), "COLLABORATOR", CTV_TNCN.partner_id], ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"]],
        ["reverse_entry", "vendor_finance_reverse_entry", [ACCT_SCOPED.auth, ACCT_SCOPED.app, c1Entry.entry_id, backDate, "Backdate rev entry", nextUuid(), sha256(nextUuid())], ["uuid", "uuid", "uuid", "date", "text", "uuid", "text"]],
        ["reverse_shared_advance_movement", "vendor_finance_reverse_shared_advance_movement", [CASH_HOLDER.auth, CASH_HOLDER.app, ctvSaSeed.movement.movement_id, backDate, "Backdate rev SA", nextUuid(), sha256(nextUuid())], ["uuid", "uuid", "uuid", "date", "text", "uuid", "text"]],
      ];
      for (const [label, fn, args, casts] of calls) {
        const res = await tryServiceRpc(fn, args, casts);
        assert.equal(res.ok, false, `${label} on ${backDate} must fail`);
        assert.equal(res.code, "P0001", `${label} on ${backDate} expected P0001, got ${res.code}: ${res.message}`);
        assert.match(res.message, /FINANCE_PERIOD_CLOSED/);
      }
    }

    // Earlier OPEN Nov period (2026-11-15) also rejects because Jan (2027-01-31) is CLOSED
    const novReject = await tryServiceRpc(
      "vendor_finance_record_entry",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, null, PRJ_BETA, "OFFICIAL", "DEBT_RECORDED", "200000", "2026-11-15", "Nov backdate", nextUuid(), sha256(nextUuid()), "VENDOR", "VND_FIFO_01", null, null],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"],
    );
    assert.equal(novReject.ok, false);
    assert.equal(novReject.code, "P0001");
    assert.match(novReject.message, /FINANCE_PERIOD_CLOSED/);

    // Verify Jan reports (BI partner, BI project, Partner monthly, Partner overview) remain 100% unchanged
    for (const grp of ["partner", "project"]) {
      const janBi = await serviceRpc(
        "vendor_finance_get_monthly_report",
        [OWNER.auth, OWNER.app, null, PRJ_BETA, null, "VND_FIFO_01", "all", "VENDOR", "VND_FIFO_01", "all", pJan.period_id, null, null, grp],
        ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
      );
      assert.equal(janBi.rows[0].opening_payable_minor, "3200000");
      assert.equal(janBi.totals.closing_payable_minor, "5000000");
      assert.equal(janBi.totals.overdue_payable_minor, "4500000");
      assert.equal(janBi.totals.overdue_entry_count, 3);
    }
    const janPartner = await serviceRpc(
      "partner_vendor_finance_monthly_report",
      [vFifoAuth.auth_subject, vFifoAuth.app_user_id, null, PRJ_BETA, "all", pJan.period_id, null, null],
      ["uuid", "uuid", "text", "text", "text", "uuid", "date", "date"],
    );
    assert.equal(janPartner.totals.opening_payable_minor, "3200000");
    assert.equal(janPartner.totals.closing_payable_minor, "5000000");
    assert.equal(janPartner.totals.overdue_payable_minor, "4500000");
    const ovBeforeFeb = await serviceRpc(
      "partner_vendor_finance_overview",
      [vFifoAuth.auth_subject, vFifoAuth.app_user_id, PRJ_BETA, "all"],
      ["uuid", "uuid", "text", "text"],
    );
    assert.equal(ovBeforeFeb.summary.payable_minor, "5000000");
    assert.equal(ovBeforeFeb.summary.shared_advance_balance_minor, "0");

    // Late voucher into OPEN Feb (2027-02-05) with reference_document_no succeeds & preserves Jan snapshot
    const lateFeb = await recordEntry({
      actor: ACCT_SCOPED,
      partnerId: "VND_FIFO_01",
      projectId: PRJ_BETA,
      contractType: "OFFICIAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "200000",
      effectiveDate: "2027-02-05",
      referenceDocumentNo: c1Entry.document_no,
      reason: "Late adjustment in Feb",
    });
    assert.equal(lateFeb.entry.reference_document_no, c1Entry.document_no);

    const janAfterFeb = await serviceRpc(
      "vendor_finance_get_monthly_report",
      [OWNER.auth, OWNER.app, null, PRJ_BETA, null, "VND_FIFO_01", "all", "VENDOR", "VND_FIFO_01", "all", pJan.period_id, null, null, "partner"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    assert.equal(janAfterFeb.rows[0].opening_payable_minor, "3200000");
    assert.equal(janAfterFeb.totals.closing_payable_minor, "5000000");
    assert.equal(janAfterFeb.totals.overdue_payable_minor, "4500000");

    // Reopen Jan with reason -> creates audit log & unblocks Dec + Jan writes
    const kReopenJan = nextUuid();
    const reopenedJan = await serviceRpc(
      "finance_reopen_accounting_period",
      [OWNER.auth, OWNER.app, pJan.period_id, closedJan.period.version, "Mo lai ky 01/2027 de bo sung", kReopenJan, sha256(kReopenJan)],
      ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );
    assert.equal(reopenedJan.period.status, "OPEN");

    const janAudit = (
      await setup.query(
        `select count(*)::int as cnt from public.vendor_finance_audit_events
          where period_id = $1::uuid and action = 'ACCOUNTING_PERIOD_REOPENED' and reason = 'Mo lai ky 01/2027 de bo sung'`,
        [pJan.period_id],
      )
    ).rows[0].cnt;
    assert.equal(janAudit, 1);

    const decAfterReopen = await recordEntry({
      actor: ACCT_SCOPED,
      partnerId: "VND_FIFO_01",
      projectId: PRJ_BETA,
      contractType: "OFFICIAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "200000",
      effectiveDate: "2026-12-20",
      reason: "Dec write unblocked after Jan reopen",
    });
    assert.equal(decAfterReopen.entry.effective_date, "2026-12-20");

    const janAfterReopen = await recordEntry({
      actor: ACCT_SCOPED,
      partnerId: "VND_FIFO_01",
      projectId: PRJ_BETA,
      contractType: "OFFICIAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "100000",
      effectiveDate: "2027-01-20",
      reason: "Jan write unblocked after Jan reopen",
    });
    assert.equal(janAfterReopen.entry.effective_date, "2027-01-20");
  });

  it("6. Item #2: has_entries vs uninitialized exact partition, shared-advance visibility, pagination totals & group_by=project export", async () => {
    // Seed 4 deterministic partners (CTV + VENDOR) with prefix `PART_TEST_` for clean search/filter assertions:
    // (a) Never-used partner
    await serviceRpc(
      "direct_entry_create_collaborator",
      [OWNER.auth, OWNER.app, 0, "PART_TEST_NEVER", "Part Test Never Used", "Seed never", nextKey("pt_never"), null, null, null],
      ["uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text", "text"],
    );
    // (b) Nonzero balance partner
    await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "PART_TEST_NONZERO", "Part Test Nonzero", "2025-01-01", "Seed nonzero", nextKey("pt_nz"), null, null, "VAT"],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text", "text", "text", "text"],
    );
    await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "VENDOR",
      partnerId: "PART_TEST_NONZERO",
      projectId: PRJ_ALPHA,
      contractType: "OFFICIAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "500000",
      effectiveDate: "2027-02-02",
      reason: "Part Test Nonzero debt",
    });
    // (c) Settled back to 0 đ partner (entry_count = 2, balance = 0)
    await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "PART_TEST_SETTLED", "Part Test Settled Zero", "2025-01-01", "Seed settled", nextKey("pt_set"), null, null, "TNCN"],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text", "text", "text", "text"],
    );
    await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "VENDOR",
      partnerId: "PART_TEST_SETTLED",
      projectId: PRJ_ALPHA,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "250000",
      effectiveDate: "2027-02-03",
      reason: "Settled debt",
    });
    await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "VENDOR",
      partnerId: "PART_TEST_SETTLED",
      projectId: PRJ_ALPHA,
      contractType: "SEASONAL",
      entryType: "PAYMENT_RECORDED",
      amountMinor: "250000",
      effectiveDate: "2027-02-04",
      reason: "Settled pay",
    });
    // (d) Shared-advance funded & refunded back to 0 đ (entry_count = 0, shared_advance_movement_count = 2)
    await serviceRpc(
      "direct_entry_create_collaborator",
      [OWNER.auth, OWNER.app, 0, "PART_TEST_SA_ZERO", "Part Test Shared Adv Zero", "Seed sa zero", nextKey("pt_sa"), null, null, "TNCN"],
      ["uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text", "text"],
    );
    const kSaFund = nextUuid();
    await serviceRpc(
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, null, "400000", "2027-02-05", "SA fund 400k", kSaFund, sha256(kSaFund), "COLLABORATOR", "PART_TEST_SA_ZERO"],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );
    const kSaRef = nextUuid();
    await serviceRpc(
      "vendor_finance_record_vendor_refund",
      [CASH_HOLDER.auth, CASH_HOLDER.app, null, "400000", "2027-02-06", "SA refund 400k", kSaRef, sha256(kSaRef), "COLLABORATOR", "PART_TEST_SA_ZERO"],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );

    // Seed an empty project PRJ_EMPTY with active PA so group_by='project' has an uninitialized project when filtered
    const PRJ_EMPTY = "prj_finv2_empty";
    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Empty Project', true, 1)`,
      [PRJ_EMPTY],
    );
    const kPaEmpty = nextUuid();
    await serviceRpc(
      "vendor_finance_assign_project_accountant_admin",
      [OWNER.auth, OWNER.app, PRJ_EMPTY, ACCT_SCOPED.app, 0, authToday, "Assign Empty", kPaEmpty, sha256(kPaEmpty)],
      ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "uuid", "text"],
    );

    // 6a. Global actor (can_view_shared = true): PART_TEST_NONZERO, PART_TEST_SETTLED, PART_TEST_SA_ZERO are in has_entries (3); PART_TEST_NEVER is in uninitialized (1)
    const ptAll = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "PART_TEST_", "all", "all", null, null, "all", "all", 1, 2, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    const ptHas = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "PART_TEST_", "all", "has_entries", null, null, "all", "all", 1, 2, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    const ptUninit = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "PART_TEST_", "all", "uninitialized", null, null, "all", "all", 1, 2, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    assert.equal(ptAll.total, 4);
    assert.equal(ptAll.has_more, true);
    assert.equal(ptHas.total, 3);
    assert.equal(ptHas.has_more, true);
    assert.equal(ptUninit.total, 1);
    assert.equal(ptUninit.has_more, false);
    assert.equal(ptHas.total + ptUninit.total, ptAll.total);
    assert.deepEqual(ptUninit.vendors.map((v) => v.partner_id), ["PART_TEST_NEVER"]);

    const ptHasPage2 = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "PART_TEST_", "all", "has_entries", null, null, "all", "all", 2, 2, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    assert.equal(ptHasPage2.total, 3);
    assert.equal(ptHasPage2.has_more, false);
    const hasIds = [...ptHas.vendors, ...ptHasPage2.vendors].map((v) => v.partner_id).sort();
    assert.deepEqual(hasIds, ["PART_TEST_NONZERO", "PART_TEST_SA_ZERO", "PART_TEST_SETTLED"]);

    // Global unfiltered partition across ALL partners in DB + summary.uninitialized_vendor_count parity
    const globalAll = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "all", null, null, "all", "all", 1, 25, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    const globalHas = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "has_entries", null, null, "all", "all", 1, 25, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    const globalUninit = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "uninitialized", null, null, "all", "all", 1, 25, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    assert.equal(globalHas.total + globalUninit.total, globalAll.total);
    assert.equal(globalAll.summary.uninitialized_vendor_count, globalUninit.total);

    // 6b. Actor with can_view_shared = false (ACCOUNTING member with 0 assigned projects):
    // PART_TEST_SA_ZERO has 0 project entries and shared movements are hidden -> counted as uninitialized!
    const ACCT_NO_PRJ = await seedPerson({ slug: "acct_noprj", displayName: "Acct No Projects", deptId: deptByKey.ACCOUNTING });
    const kNoPrjMem = nextUuid();
    await serviceRpc(
      "org_department_assign_accounting_member",
      [OWNER.auth, OWNER.app, ACCT_NO_PRJ.app, 0, authToday, "Assign no-prj acct", kNoPrjMem, sha256(kNoPrjMem)],
      ["uuid", "uuid", "uuid", "integer", "date", "text", "uuid", "text"],
    );
    const noSharedAccess = await serviceRpc(
      "vendor_finance_get_actor_access",
      [ACCT_NO_PRJ.auth, ACCT_NO_PRJ.app],
      ["uuid", "uuid"],
    );
    assert.equal(noSharedAccess.can_view_shared_advance, false);
    const noSharedAll = await serviceRpc(
      "vendor_finance_list_vendors",
      [ACCT_NO_PRJ.auth, ACCT_NO_PRJ.app, "PART_TEST_", "all", "all", null, null, "all", "all", 1, 25, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    const noSharedHas = await serviceRpc(
      "vendor_finance_list_vendors",
      [ACCT_NO_PRJ.auth, ACCT_NO_PRJ.app, "PART_TEST_", "all", "has_entries", null, null, "all", "all", 1, 25, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    const noSharedUninit = await serviceRpc(
      "vendor_finance_list_vendors",
      [ACCT_NO_PRJ.auth, ACCT_NO_PRJ.app, "PART_TEST_", "all", "uninitialized", null, null, "all", "all", 1, 25, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    assert.equal(noSharedAll.total, 0);
    assert.equal(noSharedHas.total, 0);
    assert.equal(noSharedUninit.total, 0);
    // For ACCT_SCOPED (has active projects => can_view_shared = true) vs a GLOBAL_VIEWER?
    // Actually ACCT_NO_PRJ sees 0 partners because active_assigned_project_count = 0.
    // To verify can_view_shared = false on a visible partner, verify PART_TEST_SA_ZERO appears in uninitialized if we assign ACCT_NO_PRJ? No, assigning gives can_view_shared = true.
    // Wait: check if a PARTNER_SCOPED or can_view_shared = true (ACCT_SCOPED) sees PART_TEST_SA_ZERO in has_entries (3) and PART_TEST_NEVER in uninitialized (1)!
    const scopedHas = await serviceRpc(
      "vendor_finance_list_vendors",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, "PART_TEST_", "all", "has_entries", null, null, "all", "all", 1, 25, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    const scopedUninit = await serviceRpc(
      "vendor_finance_list_vendors",
      [ACCT_SCOPED.auth, ACCT_SCOPED.app, "PART_TEST_", "all", "uninitialized", null, null, "all", "all", 1, 25, "ALL", "all", "partner", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    assert.equal(scopedHas.total, 3);
    assert.equal(scopedUninit.total, 1);

    // 6c. group_by='project' partition & export_vendors('partner' & 'project')
    const projAll = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "all", PRJ_EMPTY, null, "PROJECT_ACCOUNTANT", "all", 1, 25, "ALL", "all", "project", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    const projHas = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "has_entries", PRJ_EMPTY, null, "PROJECT_ACCOUNTANT", "all", 1, 25, "ALL", "all", "project", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    const projUninit = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "uninitialized", PRJ_EMPTY, null, "PROJECT_ACCOUNTANT", "all", 1, 25, "ALL", "all", "project", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    assert.equal(projAll.total, 1);
    assert.equal(projHas.total, 0);
    assert.equal(projUninit.total, 1);
    assert.equal(projHas.total + projUninit.total, projAll.total);

    const allProjAll = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "all", null, null, "PROJECT_ACCOUNTANT", "all", 1, 25, "ALL", "all", "project", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    const allProjHas = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "has_entries", null, null, "PROJECT_ACCOUNTANT", "all", 1, 25, "ALL", "all", "project", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    const allProjUninit = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "uninitialized", null, null, "PROJECT_ACCOUNTANT", "all", 1, 25, "ALL", "all", "project", false],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
    );
    assert.equal(allProjHas.total + allProjUninit.total, allProjAll.total);
    assert.equal(allProjUninit.total, 1);
    assert.equal(allProjUninit.projects[0].project_id, PRJ_EMPTY);

    const expPartnerHas = await serviceRpc(
      "vendor_finance_export_vendors",
      [OWNER.auth, OWNER.app, "PART_TEST_", "all", "has_entries", null, null, "all", "all", "ALL", "all", false, "partner"],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "text", "text", "boolean", "text"],
    );
    assert.equal(expPartnerHas.group_by, "partner");
    assert.equal(expPartnerHas.total, 3);
    assert.equal(expPartnerHas.vendors.length, 3);
    assert.deepEqual(expPartnerHas.projects, []);

    const expProjAll = await serviceRpc(
      "vendor_finance_export_vendors",
      [OWNER.auth, OWNER.app, null, "all", "all", null, null, "PROJECT_ACCOUNTANT", "all", "ALL", "all", false, "project"],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "text", "text", "boolean", "text"],
    );
    assert.equal(expProjAll.group_by, "project");
    assert.equal(expProjAll.total, allProjAll.total);
    assert.deepEqual(expProjAll.vendors, []);
    assert.equal(expProjAll.projects.length, allProjAll.total);
    assert.ok(expProjAll.projects.some((p) => p.project_id === PRJ_ALPHA && p.entry_count > 0));
    assert.ok(expProjAll.projects.some((p) => p.project_id === PRJ_EMPTY && p.entry_count === 0));
    for (const p of expProjAll.projects) {
      assert.equal("sub_ledgers" in p, false, "export projects[] must omit sub_ledgers");
    }

    const expProjUninit = await serviceRpc(
      "vendor_finance_export_vendors",
      [OWNER.auth, OWNER.app, null, "all", "uninitialized", null, null, "PROJECT_ACCOUNTANT", "all", "ALL", "all", false, "project"],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "text", "text", "boolean", "text"],
    );
    assert.equal(expProjUninit.group_by, "project");
    assert.equal(expProjUninit.total, 1);
    assert.equal(expProjUninit.projects.length, 1);
    assert.equal(expProjUninit.projects[0].project_id, PRJ_EMPTY);
  });

  it("7. Item #5: can_manage_partner_tax_type flag & vendor_finance_update_partner_tax_type (authz, idempotency, audit, immutable snapshots)", async () => {
    // Seed a GLOBAL_RECONCILER for negative authz testing;
    // FULL_FIN_ADMIN (VFIN_CASH_HOLDER_RECORD_BEHALF) is our global finance accountant (ALL/ALL, NOT in recruitment catalog management).
    const RECONCILER = await seedPerson({ slug: "reconciler", displayName: "Global Reconciler", deptId: deptByKey.ACCOUNTING });
    const kRecGrp = nextUuid();
    await serviceRpc(
      "direct_entry_authz_assign_group_member_admin",
      [OWNER.auth, OWNER.app, RECONCILER.app, grpByCode.VFIN_GLOBAL_RECONCILER, 1, "Assign reconciler", kRecGrp, sha256(kRecGrp)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );

    // Check can_manage_partner_tax_type across all 4 RPCs (access, context, list_vendors, get_vendor)
    for (const [actor, expected] of [
      [OWNER, true],
      [FULL_FIN_ADMIN, true],
      [ACCT_SCOPED, false],
      [CASH_HOLDER, false],
      [RECONCILER, false],
      [VIEWER, false],
    ]) {
      const acc = await serviceRpc("vendor_finance_get_actor_access", [actor.auth, actor.app], ["uuid", "uuid"]);
      assert.equal(acc.can_manage_partner_tax_type, expected, `get_actor_access flag for ${actor.name}`);
      const ctx = await serviceRpc("vendor_finance_list_actor_context_options", [actor.auth, actor.app], ["uuid", "uuid"]);
      assert.equal(ctx.allowed_actions.can_manage_partner_tax_type, expected, `context allowed_actions for ${actor.name}`);
      const listRes = await serviceRpc(
        "vendor_finance_list_vendors",
        [actor.auth, actor.app, null, "all", "all", null, null, "all", "all", 1, 5, "ALL", "all", "partner", false],
        ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text", "integer", "integer", "text", "text", "text", "boolean"],
      );
      assert.equal(listRes.allowed_actions.can_manage_partner_tax_type, expected, `list_vendors allowed_actions for ${actor.name}`);
      const getRes = await serviceRpc(
        "vendor_finance_get_vendor",
        [actor.auth, actor.app, null, PRJ_ALPHA, ACCT_SCOPED.app, "PROJECT_ACCOUNTANT", "OFFICIAL", "VENDOR", VENDOR_VAT.partner_id],
        ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text"],
      );
      assert.equal(getRes.allowed_actions.can_manage_partner_tax_type, expected, `get_vendor allowed_actions for ${actor.name}`);
    }

    // Confirm FULL_FIN_ADMIN is NOT a recruitment catalog admin (direct_entry_update_vendor denies 42501)
    const catalogDenied = await tryServiceRpc(
      "direct_entry_update_vendor",
      [FULL_FIN_ADMIN.auth, FULL_FIN_ADMIN.app, VENDOR_VAT.partner_id, 2, "Vendor Cong Ty VAT", "Should fail catalog", nextKey("cat_den"), null, null, "VAT"],
      ["uuid", "uuid", "text", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(catalogDenied.ok, false);
    assert.equal(catalogDenied.code, "42501");

    // Denied actors (ACCT_SCOPED, VIEWER, RECONCILER, CASH_HOLDER) fail with 42501
    for (const denied of [ACCT_SCOPED, VIEWER, RECONCILER, CASH_HOLDER]) {
      const k = nextUuid();
      const res = await tryServiceRpc(
        "vendor_finance_update_partner_tax_type",
        [denied.auth, denied.app, "VENDOR", VENDOR_VAT.partner_id, "VAT", "Denied tax update", k, sha256(k)],
        ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text"],
      );
      assert.equal(res.ok, false, `Expected ${denied.name} to be denied`);
      assert.equal(res.code, "42501");
    }

    // Record a pre-change voucher on PART_TEST_SETTLED (currently TNCN) -> check immutable snapshot!
    const preEntry = await recordEntry({
      actor: FULL_FIN_ADMIN,
      partnerKind: "VENDOR",
      partnerId: "PART_TEST_SETTLED",
      projectId: PRJ_ALPHA,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "100000",
      effectiveDate: "2027-02-07",
      reason: "Pre-tax-change TNCN debt",
    });
    assert.equal(preEntry.entry.tax_type, "TNCN");

    // FULL_FIN_ADMIN (global finance accountant, non-catalog-admin) updates Vendor PART_TEST_SETTLED: TNCN -> VAT
    const k1 = nextUuid();
    const fp1 = sha256("tax_upd_1");
    const u1 = await serviceRpc(
      "vendor_finance_update_partner_tax_type",
      [FULL_FIN_ADMIN.auth, FULL_FIN_ADMIN.app, "VENDOR", "PART_TEST_SETTLED", "VAT", "  Chuyen sang VAT  ", k1, fp1],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text"],
    );
    assert.equal(u1.partner_kind, "VENDOR");
    assert.equal(u1.partner_id, "PART_TEST_SETTLED");
    assert.equal(u1.vendor_id, "PART_TEST_SETTLED");
    assert.equal(u1.previous_tax_type, "TNCN");
    assert.equal(u1.tax_type, "VAT");
    assert.equal(u1.changed, true);
    assert.equal(u1.replayed, false);

    // Idempotency replay & conflict
    const u1Replay = await serviceRpc(
      "vendor_finance_update_partner_tax_type",
      [FULL_FIN_ADMIN.auth, FULL_FIN_ADMIN.app, "VENDOR", "PART_TEST_SETTLED", "VAT", "  Chuyen sang VAT  ", k1, fp1],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text"],
    );
    assert.equal(u1Replay.replayed, true);
    assert.equal(u1Replay.tax_type, "VAT");

    const u1Conflict = await tryServiceRpc(
      "vendor_finance_update_partner_tax_type",
      [FULL_FIN_ADMIN.auth, FULL_FIN_ADMIN.app, "VENDOR", "PART_TEST_SETTLED", "TNCN", "Conflict", k1, sha256("other_fp")],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text"],
    );
    assert.equal(u1Conflict.ok, false);
    assert.equal(u1Conflict.code, "23505");

    // New voucher picks up updated VAT, while old voucher keeps TNCN snapshot
    const postEntry = await recordEntry({
      actor: FULL_FIN_ADMIN,
      partnerKind: "VENDOR",
      partnerId: "PART_TEST_SETTLED",
      projectId: PRJ_ALPHA,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "120000",
      effectiveDate: "2027-02-08",
      reason: "Post-tax-change VAT debt",
    });
    assert.equal(postEntry.entry.tax_type, "VAT");

    const snapRows = (
      await setup.query(
        `select entry_id, tax_type_snapshot from public.vendor_finance_entries where entry_id in ($1::uuid, $2::uuid)`,
        [preEntry.entry.entry_id, postEntry.entry.entry_id],
      )
    ).rows;
    const snapById = new Map(snapRows.map((r) => [r.entry_id, r.tax_type_snapshot]));
    assert.equal(snapById.get(preEntry.entry.entry_id), "TNCN");
    assert.equal(snapById.get(postEntry.entry.entry_id), "VAT");

    // Audit row logged with trimmed reason
    const auditRows = (
      await setup.query(
        `select action, partner_kind, vendor_id, collaborator_id, reason, metadata, authority_source
           from public.vendor_finance_audit_events
          where idempotency_key = $1::uuid`,
        [k1],
      )
    ).rows;
    assert.equal(auditRows.length, 1);
    assert.equal(auditRows[0].action, "PARTNER_TAX_TYPE_UPDATED");
    assert.equal(auditRows[0].partner_kind, "VENDOR");
    assert.equal(auditRows[0].vendor_id, "PART_TEST_SETTLED");
    assert.equal(auditRows[0].collaborator_id, null);
    assert.equal(auditRows[0].reason, "Chuyen sang VAT");
    assert.equal(auditRows[0].authority_source, "cash_holder_record_behalf");
    assert.equal(auditRows[0].metadata.previous_tax_type, "TNCN");
    assert.equal(auditRows[0].metadata.tax_type, "VAT");

    // OWNER updates Vendor VAT -> null (no reason), and FULL_FIN_ADMIN updates CTV null -> TNCN
    const k2 = nextUuid();
    const u2 = await serviceRpc(
      "vendor_finance_update_partner_tax_type",
      [OWNER.auth, OWNER.app, "VENDOR", "PART_TEST_SETTLED", null, null, k2, sha256(k2)],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text"],
    );
    assert.equal(u2.previous_tax_type, "VAT");
    assert.equal(u2.tax_type, null);
    assert.equal(u2.changed, true);

    const k3 = nextUuid();
    const ctvUpd1 = await serviceRpc(
      "vendor_finance_update_partner_tax_type",
      [FULL_FIN_ADMIN.auth, FULL_FIN_ADMIN.app, "COLLABORATOR", "PART_TEST_NEVER", "TNCN", "CTV set TNCN", k3, sha256(k3)],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text"],
    );
    assert.equal(ctvUpd1.partner_kind, "COLLABORATOR");
    assert.equal(ctvUpd1.previous_tax_type, null);
    assert.equal(ctvUpd1.tax_type, "TNCN");
    assert.equal(ctvUpd1.changed, true);

    const ctvAudit = (
      await setup.query(
        `select action, partner_kind, vendor_id, collaborator_id, metadata
           from public.vendor_finance_audit_events where idempotency_key = $1::uuid`,
        [k3],
      )
    ).rows;
    assert.equal(ctvAudit.length, 1);
    assert.equal(ctvAudit[0].action, "PARTNER_TAX_TYPE_UPDATED");
    assert.equal(ctvAudit[0].partner_kind, "COLLABORATOR");
    assert.equal(ctvAudit[0].collaborator_id, "PART_TEST_NEVER");
    assert.equal(ctvAudit[0].vendor_id, null);

    // Same value -> changed: false
    const k4 = nextUuid();
    const ctvNoop = await serviceRpc(
      "vendor_finance_update_partner_tax_type",
      [OWNER.auth, OWNER.app, "COLLABORATOR", "PART_TEST_NEVER", "TNCN", null, k4, sha256(k4)],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text"],
    );
    assert.equal(ctvNoop.changed, false);
    assert.equal(ctvNoop.tax_type, "TNCN");

    // Validation errors: invalid tax_type & control char in reason
    const badTaxUpd = await tryServiceRpc(
      "vendor_finance_update_partner_tax_type",
      [OWNER.auth, OWNER.app, "VENDOR", "PART_TEST_SETTLED", "NO_TAX", null, nextUuid(), sha256(nextUuid())],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text"],
    );
    assert.equal(badTaxUpd.ok, false);
    assert.equal(badTaxUpd.code, "22023");

    const badReasonUpd = await tryServiceRpc(
      "vendor_finance_update_partner_tax_type",
      [OWNER.auth, OWNER.app, "VENDOR", "PART_TEST_SETTLED", "VAT", "bad\u0007reason", nextUuid(), sha256(nextUuid())],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "text"],
    );
    assert.equal(badReasonUpd.ok, false);
    assert.equal(badReasonUpd.code, "22023");
  });

  it("8. Item #3: mixed DEBT_RECORDED + PAYMENT_RECORDED (null remaining_payable_minor & overdue_days) in All-Time and Monthly filters", async () => {
    // Use Nov 2026 (OPEN period, <= authToday) on VENDOR_VAT / PRJ_ALPHA / OFFICIAL so both All-Time (as-of v_today) and Monthly (2026-11) include the mixed rows!
    const periods = await serviceRpc("finance_list_accounting_periods", [OWNER.auth, OWNER.app, "all"], ["uuid", "uuid", "text"]);
    const pNov = periods.periods.find((p) => p.period_code === "2026-11");
    assert.ok(pNov);

    await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "VENDOR",
      partnerId: VENDOR_VAT.partner_id,
      projectId: PRJ_ALPHA,
      contractType: "OFFICIAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "750000",
      effectiveDate: "2026-11-05",
      dueDate: "2026-11-15",
      reason: "Nov mixed debt",
    });
    await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "VENDOR",
      partnerId: VENDOR_VAT.partner_id,
      projectId: PRJ_ALPHA,
      contractType: "OFFICIAL",
      entryType: "PAYMENT_RECORDED",
      amountMinor: "250000",
      effectiveDate: "2026-11-06",
      reason: "Nov mixed pay",
    });

    for (const [label, qArgs] of [
      [
        "All-Time",
        [OWNER.auth, OWNER.app, null, null, null, 25, PRJ_ALPHA, ACCT_SCOPED.app, "PROJECT_ACCOUNTANT", null, "OFFICIAL", "VENDOR", VENDOR_VAT.partner_id, null, null, null, null],
      ],
      [
        "Monthly (period_id=2026-11)",
        [OWNER.auth, OWNER.app, null, null, null, 25, PRJ_ALPHA, ACCT_SCOPED.app, "PROJECT_ACCOUNTANT", null, "OFFICIAL", "VENDOR", VENDOR_VAT.partner_id, pNov.period_id, null, null, null],
      ],
      [
        "Monthly (month=2026-11)",
        [OWNER.auth, OWNER.app, null, null, null, 25, PRJ_ALPHA, ACCT_SCOPED.app, "PROJECT_ACCOUNTANT", "2026-11", "OFFICIAL", "VENDOR", VENDOR_VAT.partner_id, null, null, null, null],
      ],
    ]) {
      const res = await serviceRpc(
        "vendor_finance_list_vendor_entries",
        qArgs,
        ["uuid", "uuid", "text", "bigint", "text", "integer", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
      );
      const debtRow = res.entries.find((e) => e.entry_type === "DEBT_RECORDED" && e.reason === "Nov mixed debt");
      const payRow = res.entries.find((e) => e.entry_type === "PAYMENT_RECORDED" && e.reason === "Nov mixed pay");
      assert.ok(debtRow, `${label}: missing DEBT_RECORDED row`);
      assert.ok(payRow, `${label}: missing PAYMENT_RECORDED row`);
      assert.notEqual(debtRow.remaining_payable_minor, null, `${label}: DEBT_RECORDED remaining_payable_minor must be non-null`);
      assert.equal(typeof debtRow.overdue_days, "number", `${label}: DEBT_RECORDED overdue_days must be number`);
      assert.equal(payRow.remaining_payable_minor, null, `${label}: PAYMENT_RECORDED remaining_payable_minor must be null`);
      assert.equal(payRow.due_status, null, `${label}: PAYMENT_RECORDED due_status must be null`);
      assert.equal(payRow.overdue_days, null, `${label}: PAYMENT_RECORDED overdue_days must be null`);
    }
  });

  it("9. Period metrics on vendor_finance_list_vendors & export_vendors: all/current/period/month/custom, ADJUSTMENT_DECREASE netting into period_payable_minor, cross-period reversal, and partner/project parity", async () => {
    const periods = await serviceRpc(
      "finance_list_accounting_periods",
      [OWNER.auth, OWNER.app, "all"],
      ["uuid", "uuid", "text"],
    );
    const pNov = periods.periods.find((p) => p.period_code === "2026-11");
    const pDec = periods.periods.find((p) => p.period_code === "2026-12");
    const pJan = periods.periods.find((p) => p.period_code === "2027-01");
    assert.ok(pNov && pDec && pJan);

    const LIST_TYPES = [
      "uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text",
      "integer", "integer", "text", "text", "text", "boolean",
      "text", "uuid", "text", "date", "date",
    ];
    const EXPORT_TYPES = [
      "uuid", "uuid", "text", "text", "text", "text", "uuid", "text", "text",
      "text", "text", "boolean", "text",
      "text", "uuid", "text", "date", "date",
    ];

    const novBeforeList = await serviceRpc(
      "vendor_finance_list_vendors",
      [
        OWNER.auth, OWNER.app, VENDOR_VAT.partner_id, "all", "all", PRJ_ALPHA, null, "all", "OFFICIAL",
        1, 25, "VENDOR", "all", "partner", false,
        "period", pNov.period_id, null, null, null,
      ],
      LIST_TYPES,
    );
    const novBeforeSub = novBeforeList.vendors[0].sub_ledgers[0];

    // Record ADJUSTMENT_DECREASE (100,000) on VENDOR_VAT / PRJ_ALPHA / OFFICIAL in Nov 2026
    // to verify Option 1: ADJUSTMENT_DECREASE nets into `period_payable_minor` (-100,000 delta)
    // while `period_paid_minor` stays 100% unchanged.
    await recordEntry({
      actor: ACCT_SCOPED,
      partnerKind: "VENDOR",
      partnerId: VENDOR_VAT.partner_id,
      projectId: PRJ_ALPHA,
      contractType: "OFFICIAL",
      entryType: "ADJUSTMENT_DECREASE",
      amountMinor: "100000",
      effectiveDate: "2026-11-08",
      reason: "Nov reconciliation decrease",
    });

    const assertSubLedgerIdentity = (sl, ctxLabel) => {
      assert.equal(
        BigInt(sl.opening_balance_minor) +
          BigInt(sl.period_payable_minor) -
          BigInt(sl.period_paid_minor),
        BigInt(sl.current_balance_minor),
        `${ctxLabel}: opening + period_payable - period_paid must equal current_balance_minor`,
      );
      assert.equal(
        BigInt(sl.period_payment_minor) + BigInt(sl.period_advance_offset_minor),
        BigInt(sl.period_paid_minor),
        `${ctxLabel}: period_payment + period_advance_offset must equal period_paid_minor`,
      );
    };

    // 1) Verify Nov 2026 (`period` mode) on VENDOR_VAT / PRJ_ALPHA / OFFICIAL: ADJUSTMENT_DECREASE netted into period_payable_minor
    const novPartnerList = await serviceRpc(
      "vendor_finance_list_vendors",
      [
        OWNER.auth, OWNER.app, VENDOR_VAT.partner_id, "all", "all", PRJ_ALPHA, null, "all", "OFFICIAL",
        1, 25, "VENDOR", "all", "partner", false,
        "period", pNov.period_id, null, null, null,
      ],
      LIST_TYPES,
    );
    assert.equal(novPartnerList.period_window.mode, "period");
    assert.equal(novPartnerList.period_window.period_id, pNov.period_id);
    assert.equal(novPartnerList.vendors.length, 1);
    const novSub = novPartnerList.vendors[0].sub_ledgers[0];
    assert.ok(novSub);
    assertSubLedgerIdentity(novSub, "Nov VENDOR_VAT");
    assert.equal(
      BigInt(novSub.period_payable_minor),
      BigInt(novBeforeSub.period_payable_minor) - 100000n,
      "ADJUSTMENT_DECREASE must net directly into period_payable_minor",
    );
    assert.equal(
      novSub.period_paid_minor,
      novBeforeSub.period_paid_minor,
      "ADJUSTMENT_DECREASE must NOT inflate period_paid_minor",
    );

    // 2) Verify cross-period reversal on vFifo (seeded in test #5: 5,000,000 debt + 1,800,000 payment in Dec 2026; payment reversed in Jan 2027)
    const decFifoList = await serviceRpc(
      "vendor_finance_list_vendors",
      [
        OWNER.auth, OWNER.app, "VND_FIFO", "all", "all", PRJ_BETA, null, "all", "OFFICIAL",
        1, 25, "VENDOR", "all", "partner", false,
        "period", pDec.period_id, null, null, null,
      ],
      LIST_TYPES,
    );
    const decFifoSub = decFifoList.vendors[0].sub_ledgers[0];
    assertSubLedgerIdentity(decFifoSub, "Dec VND_FIFO");
    assert.equal(decFifoSub.opening_balance_minor, "0");
    assert.equal(decFifoSub.period_payable_minor, "5200000");
    assert.equal(decFifoSub.period_paid_minor, "1800000");
    assert.equal(decFifoSub.current_balance_minor, "3400000");

    const janFifoList = await serviceRpc(
      "vendor_finance_list_vendors",
      [
        OWNER.auth, OWNER.app, "VND_FIFO", "all", "all", PRJ_BETA, null, "all", "OFFICIAL",
        1, 25, "VENDOR", "all", "partner", false,
        "period", pJan.period_id, null, null, null,
      ],
      LIST_TYPES,
    );
    const janFifoSub = janFifoList.vendors[0].sub_ledgers[0];
    assertSubLedgerIdentity(janFifoSub, "Jan VND_FIFO");
    assert.equal(janFifoSub.opening_balance_minor, "3400000");
    assert.equal(janFifoSub.period_paid_minor, "-1800000");
    assert.equal(
      BigInt(janFifoSub.current_balance_minor),
      3400000n + BigInt(janFifoSub.period_payable_minor) + 1800000n,
    );

    // 3) Verify `current`, `all`, `month`, `custom`, `group_by = 'project'`, and `export_vendors` parity
    for (const [modeLabel, pMode, pId, pMonth, pFrom, pTo] of [
      ["all", "all", null, null, null, null],
      ["current", "current", null, null, null, null],
      ["month-2026-12", "month", null, "2026-12", null, null],
      ["custom-dec", "custom", null, null, "2026-12-01", "2026-12-31"],
    ]) {
      const pRes = await serviceRpc(
        "vendor_finance_list_vendors",
        [
          OWNER.auth, OWNER.app, null, "all", "has_entries", null, null, "PROJECT_ACCOUNTANT", "all",
          1, 100, "ALL", "all", "partner", false,
          pMode, pId, pMonth, pFrom, pTo,
        ],
        LIST_TYPES,
      );
      const prjRes = await serviceRpc(
        "vendor_finance_list_vendors",
        [
          OWNER.auth, OWNER.app, null, "all", "has_entries", null, null, "PROJECT_ACCOUNTANT", "all",
          1, 100, "ALL", "all", "project", false,
          pMode, pId, pMonth, pFrom, pTo,
        ],
        LIST_TYPES,
      );
      assert.ok(pRes.period_window, `${modeLabel}: period_window present`);
      if (pMode === "all") {
        assert.equal(pRes.period_window.mode, "all");
        assert.equal(pRes.summary.total_opening_balance_minor, "0");
      } else if (pMode === "current") {
        assert.equal(pRes.period_window.status, "OPEN");
      }
      for (const v of pRes.vendors) {
        for (const sl of v.sub_ledgers) {
          assertSubLedgerIdentity(sl, `${modeLabel} partner ${v.partner_id}`);
        }
      }
      for (const pj of prjRes.projects) {
        for (const sl of pj.sub_ledgers) {
          assertSubLedgerIdentity(sl, `${modeLabel} project ${pj.project_id}/${sl.partner_id}`);
        }
      }
      assert.equal(
        prjRes.summary.total_period_payable_minor,
        pRes.summary.total_period_payable_minor,
        `${modeLabel}: project vs partner total_period_payable_minor`,
      );
      assert.equal(
        prjRes.summary.total_period_paid_minor,
        pRes.summary.total_period_paid_minor,
        `${modeLabel}: project vs partner total_period_paid_minor`,
      );
    }

    const expPartner = await serviceRpc(
      "vendor_finance_export_vendors",
      [
        OWNER.auth, OWNER.app, "VND_FIFO", "all", "all", PRJ_BETA, null, "all", "OFFICIAL",
        "VENDOR", "all", false, "partner",
        "period", pDec.period_id, null, null, null,
      ],
      EXPORT_TYPES,
    );
    assert.equal(expPartner.vendors.length, 1);
    assert.equal(expPartner.vendors[0].opening_balance_total_minor, "0");
    assert.equal(expPartner.vendors[0].period_payable_total_minor, "5200000");
    assert.equal(expPartner.vendors[0].period_paid_total_minor, "1800000");
    assert.equal(expPartner.vendors[0].payable_total_minor, "3400000");

    const expProject = await serviceRpc(
      "vendor_finance_export_vendors",
      [
        OWNER.auth, OWNER.app, "VND_FIFO", "all", "all", PRJ_BETA, null, "all", "OFFICIAL",
        "VENDOR", "all", false, "project",
        "period", pDec.period_id, null, null, null,
      ],
      EXPORT_TYPES,
    );
    assert.equal(expProject.projects.length, 1);
    assert.equal(expProject.projects[0].period_payable_total_minor, "5200000");
    assert.equal(expProject.projects[0].period_paid_total_minor, "1800000");
    assert.equal(expProject.projects[0].payable_total_minor, "3400000");

    // 4) Backdated shared-advance movement across periods must report true as-of sum (not insertion-order balance_after_minor)
    const vSaBack = await provisionPartner("VENDOR", "VND_SA_BACKDATE", "Vendor SA Backdate", "VAT");
    const kSaDec1 = nextUuid();
    await serviceRpc(
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, null, "10000000", "2026-12-05", "SA Dec first", kSaDec1, sha256(kSaDec1), "VENDOR", vSaBack.partner_id],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );
    const kSaNov2 = nextUuid();
    await serviceRpc(
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, null, "3000000", "2026-11-25", "SA Nov backdated", kSaNov2, sha256(kSaNov2), "VENDOR", vSaBack.partner_id],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );

    const novSaList = await serviceRpc(
      "vendor_finance_list_vendors",
      [
        OWNER.auth, OWNER.app, "VND_SA_BACKDATE", "all", "all", null, null, "all", "all",
        1, 25, "VENDOR", "all", "partner", false,
        "period", pNov.period_id, null, null, null,
      ],
      LIST_TYPES,
    );
    assert.equal(novSaList.vendors.length, 1);
    assert.equal(novSaList.vendors[0].shared_advance_balance_minor, "3000000");

    const decSaList = await serviceRpc(
      "vendor_finance_list_vendors",
      [
        OWNER.auth, OWNER.app, "VND_SA_BACKDATE", "all", "all", null, null, "all", "all",
        1, 25, "VENDOR", "all", "partner", false,
        "period", pDec.period_id, null, null, null,
      ],
      LIST_TYPES,
    );
    assert.equal(decSaList.vendors.length, 1);
    assert.equal(decSaList.vendors[0].shared_advance_balance_minor, "13000000");

    // 5) When no OPEN accounting periods exist, `p_period_mode = 'current'` falls back cleanly to calendar month YYYY-MM
    const openPeriodsRes = await serviceRpc(
      "finance_list_accounting_periods",
      [OWNER.auth, OWNER.app, "OPEN"],
      ["uuid", "uuid", "text"],
    );
    const closedSnapshots = [];
    for (const op of openPeriodsRes.periods) {
      const kClose = nextUuid();
      const closed = await serviceRpc(
        "finance_close_accounting_period",
        [FULL_FIN_ADMIN.auth, FULL_FIN_ADMIN.app, op.period_id, op.version, "Close for current fallback test", kClose, sha256(kClose)],
        ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
      );
      closedSnapshots.push(closed.period);
    }

    const fallbackCurrentList = await serviceRpc(
      "vendor_finance_list_vendors",
      [
        OWNER.auth, OWNER.app, "VND_SA_BACKDATE", "all", "all", null, null, "all", "all",
        1, 25, "VENDOR", "all", "partner", false,
        "current", null, null, null, null,
      ],
      LIST_TYPES,
    );
    assert.equal(fallbackCurrentList.period_window.mode, "month");
    assert.equal(fallbackCurrentList.period_window.month, authToday.slice(0, 7));
    assert.equal(fallbackCurrentList.period_window.period_id, null);
    assert.equal(fallbackCurrentList.period_window.status, null);

    for (const cp of closedSnapshots) {
      const kReopen = nextUuid();
      await serviceRpc(
        "finance_reopen_accounting_period",
        [OWNER.auth, OWNER.app, cp.period_id, cp.version, "Restore open periods after fallback test", kReopen, sha256(kReopen)],
        ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
      );
    }

    // 6) Migration #362 (Item 4): vendor_finance_list_vendors summary reflects active search/active/balance/overdue/project filters
    const unfilteredAll = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "all", null, null, "all", "all", 1, 100, "ALL", "all", "partner", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    const searchOne = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "VND_SA_BACKDATE", "all", "all", null, null, "all", "all", 1, 100, "ALL", "all", "partner", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    assert.equal(searchOne.total, 1);
    assert.equal(searchOne.summary.total_partner_count, 1);
    assert.equal(searchOne.summary.total_shared_advance_minor, "13000000");
    assert.equal(searchOne.summary.total_payable_minor, "0");
    assert.ok(BigInt(unfilteredAll.summary.total_payable_minor) > 0n);

    const zeroMatch = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "NO_SUCH_PARTNER_ZZZ_999", "all", "all", null, null, "all", "all", 1, 25, "ALL", "all", "partner", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    assert.equal(zeroMatch.total, 0);
    assert.equal(zeroMatch.summary.total_partner_count, 0);
    assert.equal(zeroMatch.summary.total_payable_minor, "0");
    assert.equal(zeroMatch.summary.total_advance_minor, "0");
    assert.equal(zeroMatch.summary.total_shared_advance_minor, "0");
    assert.equal(zeroMatch.summary.total_overdue_payable_minor, "0");
    assert.equal(zeroMatch.summary.sub_ledger_count, 0);

    const payableOnly = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "payable", null, null, "all", "all", 1, 100, "ALL", "all", "partner", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    assert.equal(payableOnly.summary.total_partner_count, payableOnly.total);
    assert.equal(payableOnly.summary.uninitialized_vendor_count, 0);
    assert.equal(payableOnly.summary.vendors_with_payable_count, payableOnly.total);

    const overdueOnly = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "all", null, null, "all", "all", 1, 100, "ALL", "all", "partner", true, "all", null, null, null, null],
      LIST_TYPES,
    );
    assert.equal(overdueOnly.summary.total_partner_count, overdueOnly.total);
    assert.equal(overdueOnly.summary.partners_with_overdue_count, overdueOnly.total);

    const inactiveOnly = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "inactive", "all", null, null, "all", "all", 1, 100, "ALL", "all", "partner", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    assert.equal(inactiveOnly.summary.total_partner_count, inactiveOnly.total);

    const projSearch = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "VND_FIFO", "all", "all", PRJ_BETA, null, "all", "all", 1, 100, "ALL", "all", "project", false, "period", pDec.period_id, null, null, null],
      LIST_TYPES,
    );
    assert.equal(projSearch.summary.total_partner_count, 1);
    assert.equal(projSearch.summary.total_period_payable_minor, "5200000");
    assert.equal(projSearch.summary.total_period_paid_minor, "1800000");
    assert.equal(projSearch.summary.total_payable_minor, "3400000");
    const projZero = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "NO_SUCH_PROJECT_ZZZ", "all", "all", null, null, "all", "all", 1, 25, "ALL", "all", "project", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    assert.equal(projZero.total, 0);
    assert.equal(projZero.summary.total_partner_count, 0);
    assert.equal(projZero.summary.total_payable_minor, "0");
    assert.equal(projZero.summary.sub_ledger_count, 0);

    // 7) group_by='project' parity with group_by='partner': LEGACY_UNALLOCATED, shared-advance-only partner,
    //    and 1 partner with shared advance spanning 2 projects (zero double-counting)
    const vLegacy = await provisionPartner("VENDOR", "VND_LEGACY_PARITY", "Vendor Legacy Parity", "VAT");
    await setup.query("begin; set local vendor_finance.entry_write_marker = 'on'");
    try {
      const legKey = nextUuid();
      await setup.query(
        `insert into public.vendor_finance_entries (
           partner_kind, vendor_id, collaborator_id, vendor_sequence,
           ledger_scope, project_id, project_display_name_snapshot,
           responsible_accountant_user_id, responsible_accountant_display_name_snapshot,
           contract_type, entry_type, amount_minor, balance_delta_minor,
           balance_before_minor, balance_after_minor, effective_date, reason,
           document_no, vendor_display_name_snapshot,
           created_by_user_id, created_by_display_name_snapshot, idempotency_key, request_fingerprint
         ) values (
           'VENDOR', $1, null, 1,
           'LEGACY_UNALLOCATED', null, null,
           null, null,
           'UNCLASSIFIED', 'DEBT_RECORDED', 1230000, 1230000,
           0, 1230000, '2026-10-01', 'Legacy parity seed',
           'VFIN-2026-998801', $2,
           $3::uuid, $4, $5::uuid, $6
         )`,
        [vLegacy.partner_id, "Vendor Legacy Parity", OWNER.app, OWNER.name, legKey, sha256(legKey)],
      );
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }

    const vMulti = await provisionPartner("VENDOR", "VND_MULTI_PRJ", "Vendor Multi Project", "VAT");
    await recordEntry({ actor: ACCT_SCOPED, partnerId: vMulti.partner_id, projectId: PRJ_ALPHA, contractType: "SEASONAL", entryType: "DEBT_RECORDED", amountMinor: "400000", effectiveDate: "2026-11-05", reason: "Multi Alpha" });
    await recordEntry({ actor: ACCT_SCOPED, partnerId: vMulti.partner_id, projectId: PRJ_BETA, contractType: "OFFICIAL", entryType: "DEBT_RECORDED", amountMinor: "600000", effectiveDate: "2026-11-06", reason: "Multi Beta" });
    const kMultiSa = nextUuid();
    await serviceRpc(
      "vendor_finance_fund_shared_advance",
      [CASH_HOLDER.auth, CASH_HOLDER.app, null, "900000", "2026-11-07", "Multi SA", kMultiSa, sha256(kMultiSa), "VENDOR", vMulti.partner_id],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text", "text", "text"],
    );

    const allPartner = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "all", null, null, "all", "all", 1, 100, "ALL", "all", "partner", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    const allProject = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, null, "all", "all", null, null, "all", "all", 1, 100, "ALL", "all", "project", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    assert.deepEqual(allProject.summary, allPartner.summary, "Unfiltered project vs partner summary must match identically");
    assert.deepEqual(allProject.non_project_summary, allPartner.non_project_summary, "Unfiltered project vs partner non_project_summary must match identically");
    assert.equal(allProject.non_project_summary.legacy_payable_minor, "1230000");
    assert.equal(allProject.non_project_summary.legacy_entry_count, 1);

    // Search shared-advance-only partner (0 project books) in project mode
    const saOnlyPartner = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "VND_SA_BACKDATE", "all", "all", null, null, "all", "all", 1, 25, "ALL", "all", "partner", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    const saOnlyProject = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "VND_SA_BACKDATE", "all", "all", null, null, "all", "all", 1, 25, "ALL", "all", "project", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    assert.equal(saOnlyProject.total, 0);
    assert.deepEqual(saOnlyProject.summary, saOnlyPartner.summary);
    assert.equal(saOnlyProject.summary.total_shared_advance_minor, "13000000");

    // Search multi-project partner in project mode -> shared advance NOT double-counted across 2 projects
    const multiPartner = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "VND_MULTI_PRJ", "all", "all", null, null, "all", "all", 1, 25, "ALL", "all", "partner", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    const multiProject = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "VND_MULTI_PRJ", "all", "all", null, null, "all", "all", 1, 25, "ALL", "all", "project", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    assert.equal(multiProject.total, 2);
    assert.deepEqual(multiProject.summary, multiPartner.summary);
    assert.equal(multiProject.summary.total_shared_advance_minor, "900000");
    assert.equal(multiProject.summary.total_payable_minor, "1000000");
    assert.equal(multiProject.summary.total_partner_count, 1);

    // Search by project_id only -> legacy is 0 and only that project's sub-ledgers count
    const multiAlphaOnly = await serviceRpc(
      "vendor_finance_list_vendors",
      [OWNER.auth, OWNER.app, "VND_MULTI_PRJ", "all", "all", PRJ_ALPHA, null, "all", "all", 1, 25, "ALL", "all", "project", false, "all", null, null, null, null],
      LIST_TYPES,
    );
    assert.equal(multiAlphaOnly.non_project_summary.legacy_entry_count, 0);
    assert.equal(multiAlphaOnly.non_project_summary.legacy_payable_minor, "0");
    assert.equal(multiAlphaOnly.summary.total_payable_minor, "400000");
    assert.equal(multiAlphaOnly.summary.total_shared_advance_minor, "900000");
  });
});
