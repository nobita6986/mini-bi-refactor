/**
 * Vendor Finance Tax Ledger (`VAT` vs `TNCN`), Default `%` Rate, Total Cost (`1A` Net + Tax),
 * Open-Period Existing Entry Tax Update (Owner Decision #4), Append-Only Single/Batch Tax
 * Settlements (`2A` + 2-Connection Race Guard), & BoD Multi-Dimension Backlog Reporting — PG18 Suite.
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

import {
  computeRecordEntriesBatchFingerprint,
  computeReverseTaxSettlementFingerprint,
  computeSettleTaxEntriesFingerprint,
  computeUpdateEntryTaxFingerprint,
  computeUpdatePartnerTaxTypeFingerprint,
} from "../src/lib/vendor-finance/vendor-finance-contract.ts";
import { createVendorFinanceRepository } from "../src/lib/vendor-finance/vendor-finance-repository.ts";
import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const PRJ_ALPHA = "prj_tax_alpha";
const PRJ_BETA = "prj_tax_beta";

let seq = 1;
function nextUuid() {
  return `98700000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `vtax_${prefix}_${seq++}`;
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

const RPC_CAST_HINTS = {
  p_auth_subject: "uuid",
  p_app_user_id: "uuid",
  p_accountant_user_id: "uuid",
  p_period_id: "uuid",
  p_entry_id: "uuid",
  p_settlement_id: "uuid",
  p_idempotency_key: "uuid",
  p_entry_ids: "uuid[]",
  p_items: "jsonb",
  p_effective_date: "date",
  p_due_date: "date",
  p_paid_date: "date",
  p_from_date: "date",
  p_to_date: "date",
  p_start_date: "date",
  p_end_date: "date",
  p_apply_tax: "boolean",
  p_settle_tax_immediately: "boolean",
  p_overdue_only: "boolean",
  p_tax_rate_bps: "integer",
  p_default_tax_rate_bps: "integer",
  p_expected_version: "integer",
  p_page: "integer",
  p_page_size: "integer",
  p_limit: "integer",
};

function createPgServiceRoleRepo(pgClient) {
  return createVendorFinanceRepository(async (fnName, argsObj) => {
    const entries = Object.entries(argsObj).filter(([, v]) => v !== undefined);
    const namedParams = entries.map(([k], idx) => {
      const cast = RPC_CAST_HINTS[k] ?? "text";
      return `${k} => $${idx + 1}::${cast}`;
    });
    const values = entries.map(([k, v]) => (k === "p_items" ? JSON.stringify(v) : v));
    const sql = `select public.${fnName}(${namedParams.join(", ")}) as data`;
    await pgClient.query("begin; set local statement_timeout = '15s'; set local role service_role");
    try {
      const res = await pgClient.query(sql, values);
      await pgClient.query("commit");
      return { data: res.rows[0]?.data ?? null, error: null };
    } catch (err) {
      await pgClient.query("rollback").catch(() => {});
      return {
        data: null,
        error: {
          code: err?.code ?? "ERR",
          message: err?.message ?? String(err),
          details: err?.detail ?? null,
          hint: err?.hint ?? null,
        },
      };
    }
  });
}

const HAS_PG18 = Boolean(binary("initdb") && binary("pg_ctl"));

describe("Vendor Finance Tax Ledger, Settlement Concurrency & BoD Backlog Reporting (PG18)", { skip: !HAS_PG18 }, () => {
  let tmpDir = null;
  let pgData = null;
  let port = null;
  let pgCtl = null;
  let started = false;
  let setup = null;
  let connA = null;
  let connB = null;
  let repo = null;
  let repoA = null;
  let repoB = null;
  const clients = [];

  let OWNER = null;
  let ACCT_SCOPED = null;
  let VIEWER = null;
  let deptByKey = {};
  let grpByCode = {};
  let authToday = null;

  let VENDOR_VAT = null;
  let CTV_TNCN = null;
  let periodNov = null;
  let periodDec = null;

  let entryVatNovUnpaid = null;
  let entryVatNovPaidImmediate = null;
  let entryVatDecNoTaxThenEdited = null;
  let entryTncnNov = null;
  let entryTncnDec = null;

  async function serviceRpc(fnName, args = [], casts = []) {
    const placeholders = args
      .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
      .join(", ");
    const sql = `select public.${fnName}(${placeholders}) as data`;
    await setup.query("begin; set local statement_timeout = '15s'; set local role service_role");
    try {
      const res = await setup.query(sql, args);
      await setup.query("commit");
      return res.rows[0]?.data;
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
  }

  async function seedPerson({ slug, displayName, deptId }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `EMP-TAX-${slug.toUpperCase()}-${seq++}`;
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
    return { auth_subject: auth, app_user_id: app, auth, app, name: displayName };
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "vfin-tax-ledger-db-"));
    pgData = path.join(tmpDir, "pgdata");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "-E", "UTF8"], { ignoreOutput: true });
    runBin(
      pgCtl,
      ["-D", pgData, "-o", `-p ${port} -h 127.0.0.1 -k ""`, "-w", "start"],
      { ignoreOutput: true },
    );
    started = true;

    setup = await connect(port, "vfin_tax_setup");
    connA = await connect(port, "vfin_tax_conn_a");
    connB = await connect(port, "vfin_tax_conn_b");
    clients.push(setup, connA, connB);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18taxledger", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });

    repo = createPgServiceRoleRepo(setup);
    repoA = createPgServiceRoleRepo(connA);
    repoB = createPgServiceRoleRepo(connB);

    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    const { rows: grps } = await setup.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));
    authToday = (await setup.query("select public.direct_entry_authorization_date()::text as today")).rows[0].today;

    OWNER = await seedPerson({ slug: "owner", displayName: "Tax Owner Admin", deptId: deptByKey.MANAGEMENT_BOD });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, OWNER.app],
    );

    ACCT_SCOPED = await seedPerson({ slug: "acct", displayName: "Tax Scoped Accountant", deptId: deptByKey.ACCOUNTING });
    const kAcctMem = nextUuid();
    await serviceRpc(
      "org_department_assign_accounting_member",
      [OWNER.auth, OWNER.app, ACCT_SCOPED.app, 0, authToday, "Assign acct", kAcctMem, sha256(kAcctMem)],
      ["uuid", "uuid", "uuid", "integer", "date", "text", "uuid", "text"],
    );

    VIEWER = await seedPerson({ slug: "bodviewer", displayName: "BoD Viewer", deptId: deptByKey.MANAGEMENT_BOD });
    const kViewGrp = nextUuid();
    await serviceRpc(
      "direct_entry_authz_assign_group_member_admin",
      [OWNER.auth, OWNER.app, VIEWER.app, grpByCode.VFIN_GLOBAL_VIEWER, 1, "Assign BoD viewer", kViewGrp, sha256(kViewGrp)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );

    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Compal Tax Alpha', true, 1),
              ($2, 'Foxconn Tax Beta', true, 1)`,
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

    await serviceRpc(
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, "VND_TAX_VAT", "Vendor VAT 8%", "2025-01-01", "Seed vendor", nextKey("cv"), null, null, "VAT"],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text", "text", "text", "text"],
    );
    await serviceRpc(
      "direct_entry_create_collaborator",
      [OWNER.auth, OWNER.app, 0, "CTV_TAX_TNCN", "CTV TNCN 10%", "Seed CTV", nextKey("cc"), null, null, "TNCN"],
      ["uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text", "text"],
    );
    VENDOR_VAT = { partner_kind: "VENDOR", partner_id: "VND_TAX_VAT" };
    CTV_TNCN = { partner_kind: "COLLABORATOR", partner_id: "CTV_TAX_TNCN" };

    // Create 2 open accounting periods: Nov 2026 & Dec 2026
    const pNovRes = await repo.createAccountingPeriod({
      ...OWNER,
      label: "Kỳ 11/2026",
      start_date: "2026-11-01",
      end_date: "2026-11-30",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("p2026-11"),
    });
    assert.equal(pNovRes.ok, true);
    periodNov = pNovRes.data.period;

    const pDecRes = await repo.createAccountingPeriod({
      ...OWNER,
      label: "Kỳ 12/2026",
      start_date: "2026-12-01",
      end_date: "2026-12-31",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("p2026-12"),
    });
    assert.equal(pDecRes.ok, true);
    periodDec = pDecRes.data.period;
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

  it("1. Partner default % tax rate (default_tax_rate_bps) update, validation & context projection", async () => {
    const kVat = nextUuid();
    const updVat = await repo.updatePartnerTaxType({
      ...OWNER,
      partner_kind: "VENDOR",
      partner_id: VENDOR_VAT.partner_id,
      tax_type: "VAT",
      default_tax_rate_bps: 800,
      reason: "Cấu hình VAT 8% mặc định cho Vendor",
      idempotency_key: kVat,
      request_fingerprint: computeUpdatePartnerTaxTypeFingerprint({
        partner_kind: "VENDOR",
        partner_id: VENDOR_VAT.partner_id,
        tax_type: "VAT",
        default_tax_rate_bps: 800,
        reason: "Cấu hình VAT 8% mặc định cho Vendor",
      }),
    });
    assert.equal(updVat.ok, true);
    assert.equal(updVat.data.tax_type, "VAT");
    assert.equal(updVat.data.default_tax_rate_bps, 800);

    const kTncn = nextUuid();
    const updTncn = await repo.updatePartnerTaxType({
      ...OWNER,
      partner_kind: "COLLABORATOR",
      partner_id: CTV_TNCN.partner_id,
      tax_type: "TNCN",
      default_tax_rate_bps: 1000,
      reason: "Cấu hình TNCN 10% mặc định cho CTV",
      idempotency_key: kTncn,
      request_fingerprint: computeUpdatePartnerTaxTypeFingerprint({
        partner_kind: "COLLABORATOR",
        partner_id: CTV_TNCN.partner_id,
        tax_type: "TNCN",
        default_tax_rate_bps: 1000,
        reason: "Cấu hình TNCN 10% mặc định cho CTV",
      }),
    });
    assert.equal(updTncn.ok, true);
    assert.equal(updTncn.data.tax_type, "TNCN");
    assert.equal(updTncn.data.default_tax_rate_bps, 1000);

    // Invalid >100% bps rejected fail-closed
    const badRate = await repo.updatePartnerTaxType({
      ...OWNER,
      partner_kind: "VENDOR",
      partner_id: VENDOR_VAT.partner_id,
      tax_type: "VAT",
      default_tax_rate_bps: 12000,
      reason: "Invalid rate",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("bad-rate"),
    });
    assert.equal(badRate.ok, false);
    assert.equal(badRate.code, "VENDOR_FINANCE_TAX_RATE_INVALID");

    const ctxRes = await repo.listContextOptions(ACCT_SCOPED);
    assert.equal(ctxRes.ok, true);
    const vCtx = ctxRes.data.vendors.find((v) => v.vendor_id === VENDOR_VAT.partner_id);
    const cCtx = ctxRes.data.collaborators?.find((c) => c.collaborator_id === CTV_TNCN.partner_id);
    assert.equal(vCtx?.default_tax_rate_bps, 800);
    assert.equal(cCtx?.default_tax_rate_bps, 1000);
  });

  it("2. Decision 1A (Net + Tax): entry tax snapshots, immediate VAT settlement, apply_tax=false, and batch import with % Thuế", async () => {
    // (a) Vendor VAT default 8% on 10,000,000 in Nov -> base balance = 10,000,000, unpaid VAT = 800,000
    const r1 = await repo.recordEntry({
      ...ACCT_SCOPED,
      partner_kind: "VENDOR",
      vendor_id: VENDOR_VAT.partner_id,
      project_id: PRJ_ALPHA,
      period_id: periodNov.period_id,
      contract_type: "SEASONAL",
      entry_type: "DEBT_RECORDED",
      amount_minor: "10000000",
      effective_date: "2026-11-10",
      due_date: "2026-11-25",
      reference_document_no: "INV-NOV-01",
      reason: "Công nợ T11 VAT 8% mặc định",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("r1"),
    });
    assert.equal(r1.ok, true);
    entryVatNovUnpaid = r1.data.entry;
    assert.equal(entryVatNovUnpaid.amount_minor, "10000000");
    assert.equal(entryVatNovUnpaid.balance_after_minor, "10000000");
    assert.equal(entryVatNovUnpaid.tax_type, "VAT");
    assert.equal(entryVatNovUnpaid.tax_payee_kind, "PARTNER_VAT");
    assert.equal(entryVatNovUnpaid.tax_rate_bps, 800);
    assert.equal(entryVatNovUnpaid.tax_amount_minor, "800000");
    assert.equal(entryVatNovUnpaid.tax_settlement_status, "UNPAID");
    assert.equal(entryVatNovUnpaid.can_settle_tax, true);
    assert.equal(entryVatNovUnpaid.can_edit_tax, true);

    // (b) Vendor VAT 10% override + settle_tax_immediately = true on 5,000,000 in Nov
    const r2 = await repo.recordEntry({
      ...ACCT_SCOPED,
      partner_kind: "VENDOR",
      vendor_id: VENDOR_VAT.partner_id,
      project_id: PRJ_ALPHA,
      period_id: periodNov.period_id,
      contract_type: "SEASONAL",
      entry_type: "DEBT_RECORDED",
      amount_minor: "5000000",
      effective_date: "2026-11-15",
      apply_tax: true,
      tax_rate_bps: 1000,
      settle_tax_immediately: true,
      reference_document_no: "VAT-INV-IMMEDIATE",
      reason: "Công nợ T11 đã xuất HĐ VAT 10% thanh toán luôn",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("r2"),
    });
    assert.equal(r2.ok, true);
    entryVatNovPaidImmediate = r2.data.entry;
    assert.equal(entryVatNovPaidImmediate.balance_after_minor, "15000000");
    assert.equal(entryVatNovPaidImmediate.tax_amount_minor, "500000");
    assert.equal(entryVatNovPaidImmediate.tax_settlement_status, "PAID");
    assert.match(entryVatNovPaidImmediate.tax_settlement_document_no ?? "", /^VTAX-2026-[0-9]{6}$/);
    assert.equal(entryVatNovPaidImmediate.can_settle_tax, false);
    assert.equal(entryVatNovPaidImmediate.can_edit_tax, false);

    // (c) Vendor entry in Dec recorded initially without tax (apply_tax = false)
    const r3 = await repo.recordEntry({
      ...ACCT_SCOPED,
      partner_kind: "VENDOR",
      vendor_id: VENDOR_VAT.partner_id,
      project_id: PRJ_ALPHA,
      period_id: periodDec.period_id,
      contract_type: "SEASONAL",
      entry_type: "DEBT_RECORDED",
      amount_minor: "4000000",
      effective_date: "2026-12-05",
      apply_tax: false,
      reason: "Chứng từ T12 chờ kế toán bổ sung thuế",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("r3"),
    });
    assert.equal(r3.ok, true);
    entryVatDecNoTaxThenEdited = r3.data.entry;
    assert.equal(entryVatDecNoTaxThenEdited.tax_amount_minor, "0");
    assert.equal(entryVatDecNoTaxThenEdited.tax_settlement_status, "NONE");
    assert.equal(entryVatDecNoTaxThenEdited.can_edit_tax, true);

    // (d) CTV TNCN 10% across two periods (Nov: 20,000,000 -> 2,000,000; Dec batch: 15,000,000 -> 1,500,000)
    const r4 = await repo.recordEntry({
      ...ACCT_SCOPED,
      partner_kind: "COLLABORATOR",
      vendor_id: CTV_TNCN.partner_id,
      project_id: PRJ_BETA,
      period_id: periodNov.period_id,
      contract_type: "SEASONAL",
      entry_type: "PAYROLL_RECORDED",
      amount_minor: "20000000",
      effective_date: "2026-11-20",
      reason: "Thù lao CTV T11 khấu trừ TNCN 10%",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("r4"),
    });
    assert.equal(r4.ok, true);
    entryTncnNov = r4.data.entry;
    assert.equal(entryTncnNov.tax_type, "TNCN");
    assert.equal(entryTncnNov.tax_payee_kind, "STATE_PIT");
    assert.equal(entryTncnNov.tax_amount_minor, "2000000");
    assert.equal(entryTncnNov.tax_settlement_status, "UNPAID");

    const batchItems = [
      {
        row_number: 2,
        partner_kind: "COLLABORATOR",
        partner_id: CTV_TNCN.partner_id,
        project_id: PRJ_BETA,
        period_id: periodDec.period_id,
        contract_type: "SEASONAL",
        entry_type: "PAYROLL_RECORDED",
        amount_minor: "15000000",
        effective_date: "2026-12-08",
        due_date: null,
        reference_document_no: "BANG-KE-CTV-12",
        apply_tax: true,
        tax_rate_bps: 1000,
        reason: "Thù lao CTV T12 nhập lô Excel",
      },
    ];
    const batchPrev = await repo.previewEntriesBatch({
      ...ACCT_SCOPED,
      items: batchItems,
    });
    assert.equal(batchPrev.ok, true);
    assert.equal(batchPrev.data.can_commit, true);
    assert.equal(batchPrev.data.total_tax_minor, "1500000");

    const batchRec = await repo.recordEntriesBatch({
      ...ACCT_SCOPED,
      items: batchItems,
      batch_reason: "Nhập lô CTV T12 có TNCN 10%",
      idempotency_key: nextUuid(),
      request_fingerprint: computeRecordEntriesBatchFingerprint({
        items: batchItems,
        batch_reason: "Nhập lô CTV T12 có TNCN 10%",
      }),
    });
    assert.equal(batchRec.ok, true);
    entryTncnDec = batchRec.data.entries[0];
    assert.equal(entryTncnDec.tax_amount_minor, "1500000");
    assert.equal(entryTncnDec.tax_settlement_status, "UNPAID");
  });

  it("3. Owner Decision #4: open-period existing entry tax update, closed-period block, settled-entry block & immutability guard", async () => {
    // Direct table UPDATE without internal marker is blocked by immutability trigger
    await assert.rejects(
      () =>
        setup.query(
          "update public.vendor_finance_entries set tax_amount_minor = 999 where entry_id = $1::uuid",
          [entryVatDecNoTaxThenEdited.entry_id],
        ),
      /VENDOR_FINANCE_IMMUTABLE_RECORD/,
    );

    // Accountant updates tax on open-period Dec entry (0 -> VAT 8% = 320,000); base payable stays 19,000,000!
    const editKey = nextUuid();
    const editFp = computeUpdateEntryTaxFingerprint({
      entry_id: entryVatDecNoTaxThenEdited.entry_id,
      apply_tax: true,
      tax_rate_bps: 800,
      tax_amount_minor: null,
      settle_tax_immediately: false,
      reason: "Bổ sung thuế VAT 8% cho chứng từ cũ trong kỳ mở T12",
    });
    const updRes = await repo.updateEntryTax({
      ...ACCT_SCOPED,
      entry_id: entryVatDecNoTaxThenEdited.entry_id,
      apply_tax: true,
      tax_rate_bps: 800,
      tax_amount_minor: null,
      settle_tax_immediately: false,
      reason: "Bổ sung thuế VAT 8% cho chứng từ cũ trong kỳ mở T12",
      idempotency_key: editKey,
      request_fingerprint: editFp,
    });
    assert.equal(updRes.ok, true);
    assert.equal(updRes.data.replayed, false);
    assert.equal(updRes.data.entry.amount_minor, "4000000");
    assert.equal(updRes.data.entry.balance_after_minor, "19000000");
    assert.equal(updRes.data.entry.tax_amount_minor, "320000");
    assert.equal(updRes.data.entry.tax_settlement_status, "UNPAID");

    // Idempotent replay
    const replayRes = await repo.updateEntryTax({
      ...ACCT_SCOPED,
      entry_id: entryVatDecNoTaxThenEdited.entry_id,
      apply_tax: true,
      tax_rate_bps: 800,
      tax_amount_minor: null,
      settle_tax_immediately: false,
      reason: "Bổ sung thuế VAT 8% cho chứng từ cũ trong kỳ mở T12",
      idempotency_key: editKey,
      request_fingerprint: editFp,
    });
    assert.equal(replayRes.ok, true);
    assert.equal(replayRes.data.replayed, true);

    // Audit log recorded ENTRY_TAX_UPDATED
    const { rows: auditRows } = await setup.query(
      "select action from public.vendor_finance_audit_events where entry_id = $1::uuid and action = 'ENTRY_TAX_UPDATED'",
      [entryVatDecNoTaxThenEdited.entry_id],
    );
    assert.equal(auditRows.length, 1);

    // Already settled entry cannot have tax edited
    const settledEdit = await repo.updateEntryTax({
      ...ACCT_SCOPED,
      entry_id: entryVatNovPaidImmediate.entry_id,
      apply_tax: true,
      tax_rate_bps: 800,
      tax_amount_minor: null,
      settle_tax_immediately: false,
      reason: "Thử sửa chứng từ đã TT thuế",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("settled-edit"),
    });
    assert.equal(settledEdit.ok, false);
    assert.equal(settledEdit.code, "VENDOR_FINANCE_ENTRY_TAX_ALREADY_SETTLED");

    // Close Nov period -> editing tax on unpaid Nov entry is blocked by FINANCE_PERIOD_CLOSED
    const closeNov = await repo.closeAccountingPeriod({
      ...OWNER,
      period_id: periodNov.period_id,
      expected_version: periodNov.version,
      reason: "Khóa sổ kỳ 11/2026",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("close-nov"),
    });
    assert.equal(closeNov.ok, true);

    const closedEdit = await repo.updateEntryTax({
      ...ACCT_SCOPED,
      entry_id: entryVatNovUnpaid.entry_id,
      apply_tax: true,
      tax_rate_bps: 1000,
      tax_amount_minor: null,
      settle_tax_immediately: false,
      reason: "Thử sửa thuế kỳ đã đóng",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("closed-edit"),
    });
    assert.equal(closedEdit.ok, false);
    assert.equal(closedEdit.code, "FINANCE_PERIOD_CLOSED");
  });

  it("4. Multi-period TNCN batch settlement (even after Nov period closed!), 2-connection parallel race guard, and settlement reversal", async () => {
    // Note: Period Nov is CLOSED! Remitting Nov + Dec TNCN in Dec (`2026-12-15`) MUST succeed because
    // TNCN is remitted months later in an open payment period!
    const targetIds = [entryTncnNov.entry_id, entryTncnDec.entry_id];
    const keyA = nextUuid();
    const keyB = nextUuid();
    const fpA = computeSettleTaxEntriesFingerprint({
      tax_type: "TNCN",
      entry_ids: targetIds,
      paid_date: "2026-12-15",
      period_id: periodDec.period_id,
      reference_document_no: "GNT-KBNN-A",
      reason: "Nộp thuế TNCN T11+T12 kết nối A",
    });
    const fpB = computeSettleTaxEntriesFingerprint({
      tax_type: "TNCN",
      entry_ids: targetIds,
      paid_date: "2026-12-15",
      period_id: periodDec.period_id,
      reference_document_no: "GNT-KBNN-B",
      reason: "Nộp thuế TNCN T11+T12 kết nối B",
    });

    const [resA, resB] = await Promise.all([
      repoA.settleTaxEntries({
        ...ACCT_SCOPED,
        tax_type: "TNCN",
        entry_ids: targetIds,
        paid_date: "2026-12-15",
        period_id: periodDec.period_id,
        reference_document_no: "GNT-KBNN-A",
        reason: "Nộp thuế TNCN T11+T12 kết nối A",
        idempotency_key: keyA,
        request_fingerprint: fpA,
      }),
      repoB.settleTaxEntries({
        ...ACCT_SCOPED,
        tax_type: "TNCN",
        entry_ids: targetIds,
        paid_date: "2026-12-15",
        period_id: periodDec.period_id,
        reference_document_no: "GNT-KBNN-B",
        reason: "Nộp thuế TNCN T11+T12 kết nối B",
        idempotency_key: keyB,
        request_fingerprint: fpB,
      }),
    ]);

    const winners = [resA, resB].filter((r) => r.ok);
    const losers = [resA, resB].filter((r) => !r.ok);
    assert.equal(winners.length, 1, "Exactly one concurrent tax settlement must win");
    assert.equal(losers.length, 1, "Concurrent duplicate tax settlement must fail closed");
    assert.equal(losers[0].code, "VENDOR_FINANCE_TAX_ALREADY_SETTLED");

    const settlement = winners[0].data.settlement;
    assert.equal(settlement.tax_type, "TNCN");
    assert.equal(settlement.tax_payee_kind, "STATE_PIT");
    assert.equal(settlement.entry_count, 2);
    assert.equal(settlement.total_tax_amount_minor, "3500000");

    // Reversing a base entry that has an active tax settlement is blocked until tax settlement is reversed
    const blockedRevEntry = await repo.reverseEntry({
      ...ACCT_SCOPED,
      entry_id: entryTncnDec.entry_id,
      effective_date: "2026-12-16",
      reason: "Thử đảo chứng từ đang gắn phiếu nộp thuế",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("blocked-rev"),
    });
    assert.equal(blockedRevEntry.ok, false);
    assert.equal(blockedRevEntry.code, "VENDOR_FINANCE_ENTRY_TAX_ALREADY_SETTLED");

    // Reverse the tax settlement -> entries return to UNPAID, then re-settle on 2026-12-18 (<= authorization_date)
    const revTaxKey = nextUuid();
    const revTax = await repo.reverseTaxSettlement({
      ...ACCT_SCOPED,
      settlement_id: settlement.settlement_id,
      paid_date: "2026-12-16",
      reason: "Đảo phiếu nộp thuế để chốt lại ngày nộp thực tế 18/12",
      idempotency_key: revTaxKey,
      request_fingerprint: computeReverseTaxSettlementFingerprint({
        settlement_id: settlement.settlement_id,
        paid_date: "2026-12-16",
        reason: "Đảo phiếu nộp thuế để chốt lại ngày nộp thực tế 18/12",
      }),
    });
    assert.equal(revTax.ok, true);
    assert.equal(revTax.data.reversal_settlement.settlement_kind, "REVERSAL");
    assert.equal(revTax.data.entries.every((e) => e.tax_settlement_status === "UNPAID"), true);

    const reSettle = await repo.settleTaxEntries({
      ...ACCT_SCOPED,
      tax_type: "TNCN",
      entry_ids: targetIds,
      paid_date: "2026-12-18",
      period_id: periodDec.period_id,
      reference_document_no: "GNT-KBNN-FINAL",
      reason: "Nộp thuế TNCN T11+T12 vào ngày 18/12/2026",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("resettle-dec18"),
    });
    assert.equal(reSettle.ok, true);
  });

  it("5. Date-aware As-Of Period Backlog (Opening + Incurred - Paid = Closing), Multi-Dimension BoD Reports & 0-PII Card", async () => {
    // At end of Nov (2026-11-30):
    // - VENDOR_VAT incurred 800,000 (unpaid) + 500,000 (paid 2026-11-15) => unpaid VAT = 800,000
    // - CTV_TNCN incurred 2,000,000 in Nov, NOT paid until 2026-12-20 => unpaid TNCN as-of Nov 30 = 2,000,000!
    const novReport = await repo.getMonthlyReport({
      ...VIEWER,
      month: null,
      period_id: periodNov.period_id,
      project_id: null,
      accountant_ref: null,
      vendor_id: null,
      contract_type: "all",
      group_by: "project",
    });
    assert.equal(novReport.ok, true);
    assert.equal(novReport.data.totals.vat_tax_in_month_minor, "1300000");
    assert.equal(novReport.data.totals.vat_tax_paid_in_month_minor, "500000");
    assert.equal(novReport.data.totals.closing_unpaid_vat_minor, "800000");
    assert.equal(novReport.data.totals.tncn_tax_in_month_minor, "2000000");
    assert.equal(novReport.data.totals.tncn_tax_paid_in_month_minor, "0");
    assert.equal(novReport.data.totals.closing_unpaid_tncn_minor, "2000000");
    assert.equal(novReport.data.totals.closing_unpaid_tax_minor, "2800000");

    // At end of Dec (2026-12-31):
    // - Opening unpaid tax = 2,800,000 (800k VAT + 2,000k TNCN)
    // - Dec incurred tax = 320,000 VAT + 1,500,000 TNCN = 1,820,000
    // - Dec paid tax = 3,500,000 TNCN (paid on 2026-12-20, covering Nov 2M + Dec 1.5M!)
    // - Closing unpaid tax = 2,800,000 + 1,820,000 - 3,500,000 = 1,120,000 (all VAT: 800k Nov + 320k Dec; TNCN = 0!)
    const decReport = await repo.getMonthlyReport({
      ...VIEWER,
      month: null,
      period_id: periodDec.period_id,
      project_id: null,
      accountant_ref: null,
      vendor_id: null,
      contract_type: "all",
      group_by: "partner",
    });
    assert.equal(decReport.ok, true);
    assert.equal(decReport.data.totals.opening_unpaid_tax_minor, "2800000");
    assert.equal(decReport.data.totals.tax_in_month_minor, "1820000");
    assert.equal(decReport.data.totals.tax_paid_in_month_minor, "3500000");
    assert.equal(decReport.data.totals.closing_unpaid_vat_minor, "1120000");
    assert.equal(decReport.data.totals.closing_unpaid_tncn_minor, "0");
    assert.equal(decReport.data.totals.closing_unpaid_tax_minor, "1120000");

    // Cumulative All-Periods BoD Report (`period_mode = 'all'`) + `period_tax_summaries`
    const allReport = await repo.getMonthlyReport({
      ...VIEWER,
      period_mode: "all",
      month: null,
      project_id: null,
      accountant_ref: null,
      vendor_id: null,
      contract_type: "all",
      group_by: "project",
    });
    assert.equal(allReport.ok, true);
    assert.equal(allReport.data.totals.tax_in_month_minor, "5120000");
    assert.equal(allReport.data.totals.tax_paid_in_month_minor, "4000000");
    assert.equal(allReport.data.totals.closing_unpaid_tax_minor, "1120000");
    assert.ok((allReport.data.period_tax_summaries?.length ?? 0) >= 2);

    // Vendor list filter `balance_filter = 'unpaid_tax'` returns only VENDOR_VAT (since CTV_TNCN is fully remitted!)
    const unpaidList = await repo.listVendors({
      ...VIEWER,
      search: null,
      active: "all",
      balance_filter: "unpaid_tax",
      project_id: null,
      accountant_ref: null,
      ledger_scope: "all",
      contract_type: "all",
      period_mode: "all",
      page: 1,
      page_size: 25,
    });
    assert.equal(unpaidList.ok, true);
    assert.equal(unpaidList.data.total, 1);
    assert.equal(unpaidList.data.vendors[0].vendor_id, VENDOR_VAT.partner_id);
    assert.equal(unpaidList.data.vendors[0].unpaid_tax_minor, "1120000");

    // Vendor detail projects tax totals cleanly
    const detailVat = await repo.getVendor({
      ...VIEWER,
      vendor_id: VENDOR_VAT.partner_id,
    });
    assert.equal(detailVat.ok, true);
    assert.equal(detailVat.data.vendor.unpaid_tax_minor, "1120000");
    assert.equal(detailVat.data.vendor.totals.tax_incurred_minor, "1620000");
    assert.equal(detailVat.data.vendor.totals.tax_paid_minor, "500000");

    // Tax ledger items query works cleanly after p_settlement_status fix
    const ledgerUnpaid = await repo.listTaxLedgerItems({
      ...VIEWER,
      tax_type: "all",
      status: "UNPAID",
    });
    assert.equal(ledgerUnpaid.ok, true);
    assert.equal(ledgerUnpaid.data.summary.unpaid_vat_minor, "1120000");
    assert.equal(ledgerUnpaid.data.summary.unpaid_tncn_minor, "0");
    assert.equal(ledgerUnpaid.data.items.length, 2);

    // Home BoD 0-PII Tax Backlog RPC: visible to GLOBAL_VIEWER, null for PROJECT_SCOPED
    const bodGlobal = await repo.getBodTaxBacklog(VIEWER);
    assert.equal(bodGlobal.ok, true);
    assert.equal(bodGlobal.data?.unpaid_tax_total_minor, 1120000);
    assert.equal(bodGlobal.data?.unpaid_vat_minor, 1120000);
    assert.equal(bodGlobal.data?.unpaid_tncn_minor, 0);
    assert.equal(bodGlobal.data?.partners_with_unpaid_tax_count, 1);

    const bodScoped = await repo.getBodTaxBacklog(ACCT_SCOPED);
    assert.equal(bodScoped.ok, true);
    assert.equal(bodScoped.data, null);
  });

  it("6. Review fixes: reject future paid_date, serialize edit vs settle race, batch audit log & reverse closed-period settlement", async () => {
    // Future paid_date > authorization_date rejected fail-closed
    const futureRes = await repo.settleTaxEntries({
      ...ACCT_SCOPED,
      tax_type: "VAT",
      entry_ids: [entryVatDecNoTaxThenEdited.entry_id],
      paid_date: "2099-01-01",
      period_id: periodDec.period_id,
      reference_document_no: "FUTURE-TAX",
      reason: "Thử thanh toán thuế ngày tương lai",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("future-tax"),
    });
    assert.equal(futureRes.ok, false);
    assert.equal(futureRes.code, "VENDOR_FINANCE_DATE_INVALID");

    // Batch immediate settlement recorded TAX_SETTLEMENT_RECORDED audit event
    const immBatchItems = [
      {
        row_number: 2,
        partner_kind: "VENDOR",
        partner_id: VENDOR_VAT.partner_id,
        project_id: PRJ_ALPHA,
        period_id: periodDec.period_id,
        contract_type: "SEASONAL",
        entry_type: "DEBT_RECORDED",
        amount_minor: "1000000",
        effective_date: "2026-12-10",
        due_date: null,
        reference_document_no: "BATCH-VAT-IMM",
        apply_tax: true,
        tax_rate_bps: 800,
        settle_tax_immediately: true,
        reason: "Batch VAT 8% thanh toán luôn",
      },
    ];
    const immBatchRes = await repo.recordEntriesBatch({
      ...ACCT_SCOPED,
      items: immBatchItems,
      batch_reason: "Kiểm audit TAX_SETTLEMENT_RECORDED cho lô Excel",
      idempotency_key: nextUuid(),
      request_fingerprint: computeRecordEntriesBatchFingerprint({
        items: immBatchItems,
        batch_reason: "Kiểm audit TAX_SETTLEMENT_RECORDED cho lô Excel",
      }),
    });
    assert.equal(immBatchRes.ok, true);
    const immEntryId = immBatchRes.data.entries[0].entry_id;
    const { rows: immAudit } = await setup.query(
      "select action from public.vendor_finance_audit_events where entry_id = $1::uuid and action = 'TAX_SETTLEMENT_RECORDED'",
      [immEntryId],
    );
    assert.equal(immAudit.length, 1);

    // Concurrent update_entry_tax_v1 (zero out) vs settle_tax_entries_v1 must serialize cleanly
    const [editOutcome, settleOutcome] = await Promise.all([
      repoA.updateEntryTax({
        ...ACCT_SCOPED,
        entry_id: entryVatDecNoTaxThenEdited.entry_id,
        apply_tax: false,
        tax_rate_bps: 0,
        tax_amount_minor: "0",
        settle_tax_immediately: false,
        reason: "Xóa thuế đồng thời với tất toán",
        idempotency_key: nextUuid(),
        request_fingerprint: sha256("race-edit-zero"),
      }),
      repoB.settleTaxEntries({
        ...ACCT_SCOPED,
        tax_type: "VAT",
        entry_ids: [entryVatDecNoTaxThenEdited.entry_id],
        paid_date: "2026-12-18",
        period_id: periodDec.period_id,
        reference_document_no: "RACE-SETTLE-VAT",
        reason: "Tất toán thuế đồng thời với sửa thuế",
        idempotency_key: nextUuid(),
        request_fingerprint: sha256("race-settle-vat"),
      }),
    ]);
    // Either edit won first (settle sees tax=0 -> fails) OR settle won first (edit sees ALREADY_SETTLED -> fails)
    assert.equal(
      (editOutcome.ok ? 1 : 0) + (settleOutcome.ok ? 1 : 0),
      1,
      "Exactly one of concurrent edit-to-zero and settle must win",
    );
    if (settleOutcome.ok) {
      assert.equal(editOutcome.code, "VENDOR_FINANCE_ENTRY_TAX_ALREADY_SETTLED");
    }

    // Reversing a tax settlement whose original period (Nov) is CLOSED must succeed when reversal date is in OPEN Dec
    const revClosedPeriodVat = await repo.reverseTaxSettlement({
      ...ACCT_SCOPED,
      settlement_id: entryVatNovPaidImmediate.tax_settlement_id,
      paid_date: "2026-12-18",
      reason: "Hoàn tác phiếu VAT kỳ T11 đã đóng vào kỳ T12 đang mở",
      idempotency_key: nextUuid(),
      request_fingerprint: sha256("rev-closed-nov-vat"),
    });
    assert.equal(revClosedPeriodVat.ok, true);
    assert.equal(revClosedPeriodVat.data.reversal_settlement.settlement_kind, "REVERSAL");
    assert.equal(revClosedPeriodVat.data.reversal_settlement.paid_date, "2026-12-18");
    assert.equal(revClosedPeriodVat.data.entries.every((e) => e.tax_settlement_status === "UNPAID"), true);
  });
});
