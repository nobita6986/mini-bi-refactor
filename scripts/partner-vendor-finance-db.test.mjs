/**
 * Partner Vendor Finance Portal — Real PostgreSQL 18 Acceptance, Isolation & Reconciliation Suite.
 *
 * Pure ESM (`node --conditions=react-server --experimental-strip-types --test scripts/partner-vendor-finance-db.test.mjs`)
 * running against a dedicated native PostgreSQL 18 cluster (`initdb` + `pg_ctl`) with full
 * migration replay, covering:
 *   T1. Two Vendors in the SAME Project isolation (SQL + end-to-end Repository/API, zero PII).
 *   T2. Auth, lifecycle & edge cases (ACTIVE_MUST_CHANGE_PASSWORD allowed, CTV/Staff/revoked/
 *       mismatched/inactive/disabled blocked, VENDOR_EMPTY empty shapes).
 *   T3. Exact byte-for-byte reconciliation with `vendor_finance_get_monthly_report` across
 *       multi-book PAYABLE & ADVANCE (zero cross-book netting), in-month opening balance,
 *       combined payment + offset, refund, reversals, pagination/category filters, zero
 *       duplicate offset entries, and BigInt (> Number.MAX_SAFE_INTEGER) precision.
 *   T4. Internal finance regression & ACL (`anon`/`authenticated` 42501, Vendor blocked from
 *       internal finance RPCs, internal Accountant reads normally).
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { Client } from "pg";

import { computeAssignAccountingMemberFingerprint } from "../src/lib/departments/department-contract.ts";
import {
  handleGetPartnerFinanceMonthlyReport,
  handleGetPartnerFinanceOverview,
  handleGetPartnerFinanceTransactions,
} from "../src/lib/partner/finance-api.ts";
import { createPartnerFinanceRepository } from "../src/lib/partner/finance-repository.ts";
import {
  computeAssignProjectAccountantFingerprint,
  computeFundSharedAdvanceFingerprint,
  computeRecordEntryFingerprint,
  computeRecordPaymentWithOffsetFingerprint,
  computeRecordVendorRefundFingerprint,
  computeReverseEntryFingerprint,
  computeReverseSharedAdvanceMovementFingerprint,
} from "../src/lib/vendor-finance/vendor-finance-contract.ts";
import { runMigrationApply } from "./lib/migration-validation.mjs";

const ROOT = process.cwd();
const MIGRATION_DIR = path.join(ROOT, "supabase", "migrations");

const PRJ_SHARED = "prj_pf_shared";
const PRJ_BOOK3 = "prj_pf_book3";
const PRJ_BIGINT = "prj_pf_bigint";
const REPORT_MONTH = "2026-11";

let seq = 1;
function nextUuid() {
  return `98400000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function nextKey(prefix) {
  return `pf_db_${prefix}_${seq++}`;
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
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

const PII_FORBIDDEN_KEYS = new Set([
  "accountant_ref",
  "accountant_user_id",
  "responsible_accountant_display_name",
  "created_by_user_id",
  "created_by_display_name_snapshot",
  "reason",
  "auth_subject",
  "app_user_id",
]);

function assertNoFinancePii(payload, forbiddenValues = []) {
  const visit = (node, pathLabel) => {
    if (Array.isArray(node)) {
      node.forEach((item, idx) => visit(item, `${pathLabel}[${idx}]`));
      return;
    }
    if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) {
        assert.equal(
          PII_FORBIDDEN_KEYS.has(k.toLowerCase()),
          false,
          `Forbidden PII key "${k}" found at ${pathLabel}`,
        );
        visit(v, `${pathLabel}.${k}`);
      }
    }
  };
  visit(payload, "root");
  const serialized = JSON.stringify(payload);
  for (const val of forbiddenValues) {
    assert.equal(serialized.includes(val), false, `Forbidden PII/secret string "${val}" leaked`);
  }
}

function getReq(urlPath) {
  return new Request(`https://app.example${urlPath}`, {
    method: "GET",
    headers: { Origin: "https://app.example", Host: "app.example" },
  });
}

describe("Partner Vendor Finance Portal — PG18 Integration & Reconciliation Suite", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;

  let deptByKey = {};
  let grpByCode = {};
  let OWNER = null;
  let ACCT_1 = null;
  let CASH_HOLDER = null;

  let VENDOR_A = null;
  let VENDOR_B = null;
  let VENDOR_EMPTY = null;
  let VENDOR_BIGINT = null;
  let CTV_1 = null;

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

  function makePartnerSqlRpc() {
    return async (fnName, params) => {
      try {
        let data;
        if (fnName === "partner_vendor_finance_overview") {
          data = await serviceRpc(
            fnName,
            [
              params.p_auth_subject,
              params.p_app_user_id,
              params.p_project_id,
              params.p_contract_type,
              params.p_period_mode ?? null,
              params.p_period_id ?? null,
              params.p_month ?? null,
              params.p_from_date ?? null,
              params.p_to_date ?? null,
            ],
            ["uuid", "uuid", "text", "text", "text", "uuid", "text", "date", "date"],
          );
        } else if (fnName === "partner_vendor_finance_list_transactions") {
          data = await serviceRpc(
            fnName,
            [
              params.p_auth_subject,
              params.p_app_user_id,
              params.p_project_id,
              params.p_contract_type,
              params.p_month,
              params.p_transaction_category,
              params.p_page,
              params.p_page_size,
              params.p_period_id ?? null,
              params.p_from_date ?? null,
              params.p_to_date ?? null,
              params.p_due_status ?? null,
            ],
            ["uuid", "uuid", "text", "text", "text", "text", "integer", "integer", "uuid", "date", "date", "text"],
          );
        } else if (fnName === "partner_vendor_finance_monthly_report") {
          data = await serviceRpc(
            fnName,
            [
              params.p_auth_subject,
              params.p_app_user_id,
              params.p_month,
              params.p_project_id,
              params.p_contract_type,
              params.p_period_id ?? null,
              params.p_from_date ?? null,
              params.p_to_date ?? null,
            ],
            ["uuid", "uuid", "text", "text", "text", "uuid", "date", "date"],
          );
        } else {
          throw new Error(`Unexpected RPC ${fnName}`);
        }
        return { data, error: null };
      } catch (err) {
        return { data: null, error: { code: err?.code, message: err?.message ?? String(err) } };
      }
    };
  }

  async function makeDepsForPartner(partner) {
    const resolved = await serviceRpc("direct_entry_resolve_actor_context", [partner.auth_subject], ["uuid"]);
    const actor = {
      auth_subject: resolved.auth_subject,
      app_user_id: resolved.app_user_id,
      display_name: resolved.display_name,
      enabled: resolved.enabled,
      capabilities: resolved.capabilities ?? [],
      scopes: [{ kind: "own", reference: resolved.app_user_id, valid_from: "0001-01-01", valid_to: null }],
      self_recruiter_suggestion: null,
      partner_account: resolved.partner_account,
      session: { provider: "supabase", verification: "getUser", authenticated_at: null },
    };
    return {
      resolveSession: async () => ({
        actor: { ok: true, actor },
        response_headers: {},
      }),
      repository: createPartnerFinanceRepository(makePartnerSqlRpc()),
    };
  }

  async function seedPerson({ slug, displayName, deptId }) {
    const auth = nextUuid();
    const app = nextUuid();
    const personId = nextUuid();
    const empCode = `EMP-${slug.toUpperCase()}-${seq}`;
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

  async function provisionPartner(kind, code, displayName) {
    if (kind === "VENDOR") {
      await serviceRpc(
        "direct_entry_create_vendor",
        [OWNER.auth, OWNER.app, 0, code, displayName, "2025-01-01", `Create ${code}`, nextKey(`cr_${code}`)],
        ["uuid", "uuid", "integer", "text", "text", "date", "text", "text"],
      );
    } else {
      await serviceRpc(
        "direct_entry_create_collaborator",
        [OWNER.auth, OWNER.app, 0, code, displayName, `Create ${code}`, nextKey(`cr_${code}`)],
        ["uuid", "uuid", "integer", "text", "text", "text", "text"],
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
      `${code.toLowerCase()}@hrpartner.vn`,
    ]);
    const fin = await serviceRpc(
      "partner_account_provision_finalize",
      [OWNER.auth, OWNER.app, kind, code, beg.intent_id, beg.intent_token, authSub, null, null, nextKey(`pf_${code}`)],
      ["uuid", "uuid", "text", "text", "uuid", "uuid", "uuid", "text", "timestamptz", "text"],
    );
    assert.equal(fin.account_state, "ACTIVE");
    return {
      partner_id: fin.partner_id,
      partner_account_id: fin.partner_account_id,
      auth_subject: authSub,
      app_user_id: fin.app_user_id,
      display_name: displayName,
    };
  }

  async function recordEntry({ actor, vendorId, projectId, contractType, entryType, amountMinor, effectiveDate, reason }) {
    return serviceRpc(
      "vendor_finance_record_entry",
      [
        actor.auth,
        actor.app,
        vendorId,
        projectId,
        contractType,
        entryType,
        amountMinor,
        effectiveDate,
        reason,
        nextUuid(),
        computeRecordEntryFingerprint({
          vendor_id: vendorId,
          project_id: projectId,
          contract_type: contractType,
          entry_type: entryType,
          amount_minor: amountMinor,
          effective_date: effectiveDate,
          reason,
        }),
      ],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text"],
    );
  }

  async function fundSharedAdvance({ actor, vendorId, amountMinor, effectiveDate, reason }) {
    return serviceRpc(
      "vendor_finance_fund_shared_advance",
      [
        actor.auth,
        actor.app,
        vendorId,
        amountMinor,
        effectiveDate,
        reason,
        nextUuid(),
        computeFundSharedAdvanceFingerprint({
          vendor_id: vendorId,
          amount_minor: amountMinor,
          effective_date: effectiveDate,
          reason,
        }),
      ],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text"],
    );
  }

  async function recordRefund({ actor, vendorId, amountMinor, effectiveDate, reason }) {
    return serviceRpc(
      "vendor_finance_record_vendor_refund",
      [
        actor.auth,
        actor.app,
        vendorId,
        amountMinor,
        effectiveDate,
        reason,
        nextUuid(),
        computeRecordVendorRefundFingerprint({
          vendor_id: vendorId,
          amount_minor: amountMinor,
          effective_date: effectiveDate,
          reason,
        }),
      ],
      ["uuid", "uuid", "text", "text", "date", "text", "uuid", "text"],
    );
  }

  async function recordPaymentWithOffset({
    actor,
    vendorId,
    projectId,
    contractType,
    paymentAmountMinor,
    offsetAmountMinor,
    effectiveDate,
    reason,
  }) {
    return serviceRpc(
      "vendor_finance_record_payment_with_offset",
      [
        actor.auth,
        actor.app,
        vendorId,
        projectId,
        contractType,
        paymentAmountMinor,
        offsetAmountMinor,
        effectiveDate,
        reason,
        nextUuid(),
        computeRecordPaymentWithOffsetFingerprint({
          vendor_id: vendorId,
          project_id: projectId,
          contract_type: contractType,
          payment_amount_minor: paymentAmountMinor,
          offset_amount_minor: offsetAmountMinor,
          effective_date: effectiveDate,
          reason,
        }),
      ],
      ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text"],
    );
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "partner-finance-pg18-"));
    pgData = path.join(tmpDir, "pgdata");
    pgLog = path.join(tmpDir, "postgres.log");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--no-locale"], {
      ignoreOutput: true,
    });
    runBin(
      pgCtl,
      [
        "-D",
        pgData,
        "-l",
        pgLog,
        "-w",
        "-o",
        `-F -h 127.0.0.1 -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c deadlock_timeout=100ms -c log_min_messages=warning`,
        "start",
      ],
      { ignoreOutput: true },
    );
    started = true;

    setup = await connect(port, "partner-finance-setup");
    clients.push(setup);

    await setup.query(
      "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;" +
        " create schema auth;" +
        " create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);" +
        " create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now(), not_after timestamptz);",
    );

    const databaseUrl = `postgres://postgres@127.0.0.1:${port}/postgres`;
    const applyRes = await runMigrationApply({
      directory: MIGRATION_DIR,
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18partnerfinance", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });
    const allMigs = (await readdir(MIGRATION_DIR)).filter((f) => f.endsWith(".sql")).sort();
    assert.equal(applyRes.totalCount, allMigs.length);
    assert.equal(applyRes.appliedCount, allMigs.length);

    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));

    const { rows: grps } = await setup.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

    const { rows: [todayRow] } = await setup.query("select public.direct_entry_authorization_date()::text as today");
    const authToday = todayRow.today;

    OWNER = await seedPerson({ slug: "owner", displayName: "Owner Admin SecretName", deptId: deptByKey.MANAGEMENT_BOD });
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, OWNER.app],
    );

    ACCT_1 = await seedPerson({ slug: "acct1", displayName: "Kế Toán SecretAccountantOne", deptId: deptByKey.ACCOUNTING });
    await serviceRpc(
      "org_department_assign_accounting_member",
      [
        OWNER.auth,
        OWNER.app,
        ACCT_1.app,
        0,
        authToday,
        "Assign ACCT_1",
        nextUuid(),
        computeAssignAccountingMemberFingerprint({
          actor_app_user_id: OWNER.app,
          account_ref: ACCT_1.app,
          expected_pair_version: 0,
          effective_from: authToday,
          reason: "Assign ACCT_1",
        }),
      ],
      ["uuid", "uuid", "uuid", "integer", "date", "text", "uuid", "text"],
    );

    CASH_HOLDER = await seedPerson({ slug: "cash", displayName: "Thủ Quỹ SecretCashHolder", deptId: deptByKey.ACCOUNTING });
    const cashIdemp = nextUuid();
    await serviceRpc(
      "direct_entry_authz_assign_group_member_admin",
      [
        OWNER.auth,
        OWNER.app,
        CASH_HOLDER.app,
        grpByCode.VFIN_CASH_HOLDER,
        1,
        "Assign VFIN_CASH_HOLDER",
        cashIdemp,
        sha256(`grp:${CASH_HOLDER.app}:${grpByCode.VFIN_CASH_HOLDER}:${cashIdemp}`),
      ],
      ["uuid", "uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );

    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Dự Án Chung', true, 1),
              ($2, 'Dự Án Sổ Mở Đầu', true, 1),
              ($3, 'Dự Án BigInt', true, 1)`,
      [PRJ_SHARED, PRJ_BOOK3, PRJ_BIGINT],
    );

    for (const prj of [PRJ_SHARED, PRJ_BOOK3, PRJ_BIGINT]) {
      const reason = `Assign ACCT_1 to ${prj}`;
      await serviceRpc(
        "vendor_finance_assign_project_accountant_admin",
        [
          OWNER.auth,
          OWNER.app,
          prj,
          ACCT_1.app,
          0,
          authToday,
          reason,
          nextUuid(),
          computeAssignProjectAccountantFingerprint({
            project_id: prj,
            accountant_ref: ACCT_1.app,
            valid_from: authToday,
            expected_version: 0,
            reason,
          }),
        ],
        ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "uuid", "text"],
      );
    }

    VENDOR_A = await provisionPartner("VENDOR", "VENDOR_A", "Công Ty Vendor A");
    VENDOR_B = await provisionPartner("VENDOR", "VENDOR_B", "Công Ty Vendor B");
    VENDOR_EMPTY = await provisionPartner("VENDOR", "VENDOR_EMPTY", "Công Ty Vendor Empty");
    VENDOR_BIGINT = await provisionPartner("VENDOR", "VENDOR_BIGINT", "Công Ty Vendor BigInt");
    CTV_1 = await provisionPartner("COLLABORATOR", "CTV_1", "Cộng Tác Viên 1");

    // Seed VENDOR_A multi-book scenario across M-1 (2026-10) and M (2026-11)
    // Book 1: PRJ_SHARED + SEASONAL -> M-1 (+7,000,000), M (+5M +4M +2M -2M(rev) -3M(pay) -2.5M(offset) = +10,500,000 PAYABLE)
    await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_A.partner_id,
      projectId: PRJ_SHARED,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "10000000",
      effectiveDate: "2026-10-10",
      reason: "SECRET_REASON_VA_B1_M1_DEBT",
    });
    await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_A.partner_id,
      projectId: PRJ_SHARED,
      contractType: "SEASONAL",
      entryType: "PAYMENT_RECORDED",
      amountMinor: "3000000",
      effectiveDate: "2026-10-20",
      reason: "SECRET_REASON_VA_B1_M1_PAY",
    });
    await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_A.partner_id,
      projectId: PRJ_SHARED,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "5000000",
      effectiveDate: "2026-11-05",
      reason: "SECRET_REASON_VA_B1_DEBT5",
    });
    await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_A.partner_id,
      projectId: PRJ_SHARED,
      contractType: "SEASONAL",
      entryType: "PAYROLL_RECORDED",
      amountMinor: "4000000",
      effectiveDate: "2026-11-06",
      reason: "SECRET_REASON_VA_B1_PAYROLL4",
    });
    const revTargetEntry = await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_A.partner_id,
      projectId: PRJ_SHARED,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "2000000",
      effectiveDate: "2026-11-07",
      reason: "SECRET_REASON_VA_B1_DEBT_TO_REVERSE",
    });
    await serviceRpc(
      "vendor_finance_reverse_entry",
      [
        ACCT_1.auth,
        ACCT_1.app,
        revTargetEntry.entry.entry_id,
        "2026-11-08",
        "SECRET_REASON_VA_B1_REVERSAL",
        nextUuid(),
        computeReverseEntryFingerprint({
          entry_id: revTargetEntry.entry.entry_id,
          effective_date: "2026-11-08",
          reason: "SECRET_REASON_VA_B1_REVERSAL",
        }),
      ],
      ["uuid", "uuid", "uuid", "date", "text", "uuid", "text"],
    );

    // Book 2: PRJ_SHARED + OFFICIAL -> M-1 (+1,000,000), M (-4,000,000 ADJUSTMENT_DECREASE) => -3,000,000 ADVANCE
    await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_A.partner_id,
      projectId: PRJ_SHARED,
      contractType: "OFFICIAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "1000000",
      effectiveDate: "2026-10-15",
      reason: "SECRET_REASON_VA_B2_M1_DEBT",
    });
    await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_A.partner_id,
      projectId: PRJ_SHARED,
      contractType: "OFFICIAL",
      entryType: "ADJUSTMENT_DECREASE",
      amountMinor: "4000000",
      effectiveDate: "2026-11-15",
      reason: "SECRET_REASON_VA_B2_ADJ_DEC",
    });

    // Book 3: PRJ_BOOK3 + SEASONAL -> historical in-month OPENING_PAYABLE (6,000,000) + DEBT_RECORDED (1,500,000) => +7,500,000 PAYABLE
    // (opening batch RPCs are retired in Finance v2; pre-v2 historical OPENING_PAYABLE rows remain supported & readable)
    const legacyBatchId = nextUuid();
    await setup.query("begin; set local vendor_finance.entry_write_marker = 'on'");
    try {
      await setup.query(
        `insert into public.vendor_finance_opening_batches (
           batch_id, cutoff_date, vendor_count, skipped_zero_count,
           total_payable_minor, total_advance_minor, net_balance_minor, reason,
           created_by_user_id, created_by_display_name_snapshot, idempotency_key, request_fingerprint,
           ledger_scope, project_id, project_display_name_snapshot,
           responsible_accountant_user_id, responsible_accountant_display_name_snapshot, contract_type
         ) values (
           $1::uuid, '2026-11-01', 1, 0,
           6000000, 0, 6000000, 'SECRET_REASON_VA_B3_OPENING',
           $2::uuid, $3, $4::uuid, $5,
           'PROJECT_ACCOUNTANT', $6, 'Book 3 Project',
           $2::uuid, $3, 'SEASONAL'
         )`,
        [
          legacyBatchId,
          ACCT_1.app,
          ACCT_1.name,
          nextUuid(),
          sha256(`legacy_batch:${legacyBatchId}`),
          PRJ_BOOK3,
        ],
      );
      await setup.query(
        `insert into public.vendor_finance_entries (
           partner_kind, vendor_id, collaborator_id, vendor_sequence,
           ledger_scope, project_id, project_display_name_snapshot,
           responsible_accountant_user_id, responsible_accountant_display_name_snapshot,
           contract_type, entry_type, amount_minor, balance_delta_minor,
           balance_before_minor, balance_after_minor, effective_date, reason,
           document_no, vendor_display_name_snapshot, opening_batch_id,
           created_by_user_id, created_by_display_name_snapshot, idempotency_key, request_fingerprint
         ) values (
           'VENDOR', $1, null, 1,
           'PROJECT_ACCOUNTANT', $2, 'Book 3 Project',
           $3::uuid, $4,
           'SEASONAL', 'OPENING_PAYABLE', 6000000, 6000000,
           0, 6000000, '2026-11-01', 'SECRET_REASON_VA_B3_OPENING',
           'VFIN-2026-990001', $5, $6::uuid,
           $3::uuid, $4, $7::uuid, $8
         )`,
        [
          VENDOR_A.partner_id,
          PRJ_BOOK3,
          ACCT_1.app,
          ACCT_1.name,
          VENDOR_A.display_name,
          legacyBatchId,
          nextUuid(),
          sha256(`legacy_entry:${legacyBatchId}`),
        ],
      );
      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
    await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_A.partner_id,
      projectId: PRJ_BOOK3,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "1500000",
      effectiveDate: "2026-11-18",
      reason: "SECRET_REASON_VA_B3_DEBT",
    });

    // Shared Advance for VENDOR_A: +10M, +2M (reversed -> -2M), combined payment (3M) + offset (2.5M) on Book 1, refund (1.5M) => 6,000,000
    await fundSharedAdvance({
      actor: CASH_HOLDER,
      vendorId: VENDOR_A.partner_id,
      amountMinor: "10000000",
      effectiveDate: "2026-11-10",
      reason: "SECRET_REASON_VA_SA_FUND10",
    });
    const revTargetMov = await fundSharedAdvance({
      actor: CASH_HOLDER,
      vendorId: VENDOR_A.partner_id,
      amountMinor: "2000000",
      effectiveDate: "2026-11-11",
      reason: "SECRET_REASON_VA_SA_FUND_TO_REVERSE",
    });
    await serviceRpc(
      "vendor_finance_reverse_shared_advance_movement",
      [
        CASH_HOLDER.auth,
        CASH_HOLDER.app,
        revTargetMov.movement.movement_id,
        "2026-11-11",
        "SECRET_REASON_VA_SA_REVERSAL",
        nextUuid(),
        computeReverseSharedAdvanceMovementFingerprint({
          movement_id: revTargetMov.movement.movement_id,
          effective_date: "2026-11-11",
          reason: "SECRET_REASON_VA_SA_REVERSAL",
        }),
      ],
      ["uuid", "uuid", "uuid", "date", "text", "uuid", "text"],
    );
    await recordPaymentWithOffset({
      actor: OWNER,
      vendorId: VENDOR_A.partner_id,
      projectId: PRJ_SHARED,
      contractType: "SEASONAL",
      paymentAmountMinor: "3000000",
      offsetAmountMinor: "2500000",
      effectiveDate: "2026-11-12",
      reason: "SECRET_REASON_VA_B1_PAY_OFFSET",
    });
    await recordRefund({
      actor: CASH_HOLDER,
      vendorId: VENDOR_A.partner_id,
      amountMinor: "1500000",
      effectiveDate: "2026-11-19",
      reason: "SECRET_REASON_VA_SA_REFUND",
    });

    // Seed VENDOR_B inside the SAME project (PRJ_SHARED) across SEASONAL & OFFICIAL + shared advance
    await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_B.partner_id,
      projectId: PRJ_SHARED,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "99000000",
      effectiveDate: "2026-11-04",
      reason: "SECRET_REASON_VB_SEASONAL",
    });
    await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_B.partner_id,
      projectId: PRJ_SHARED,
      contractType: "OFFICIAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "44000000",
      effectiveDate: "2026-11-09",
      reason: "SECRET_REASON_VB_OFFICIAL",
    });
    await fundSharedAdvance({
      actor: CASH_HOLDER,
      vendorId: VENDOR_B.partner_id,
      amountMinor: "33000000",
      effectiveDate: "2026-11-14",
      reason: "SECRET_REASON_VB_SA_FUND",
    });

    // Seed VENDOR_BIGINT (> Number.MAX_SAFE_INTEGER: 9007199254740995 + 5 = "9007199254741000")
    await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_BIGINT.partner_id,
      projectId: PRJ_BIGINT,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "9007199254740995",
      effectiveDate: "2026-11-20",
      reason: "SECRET_REASON_BIGINT_1",
    });
    await recordEntry({
      actor: ACCT_1,
      vendorId: VENDOR_BIGINT.partner_id,
      projectId: PRJ_BIGINT,
      contractType: "SEASONAL",
      entryType: "DEBT_RECORDED",
      amountMinor: "5",
      effectiveDate: "2026-11-21",
      reason: "SECRET_REASON_BIGINT_2",
    });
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

  it("T1. Two Vendors in the SAME Project isolation (SQL + API, zero PII)", async () => {
    const forbiddenStrings = [
      ACCT_1.name,
      ACCT_1.app,
      ACCT_1.auth,
      CASH_HOLDER.name,
      CASH_HOLDER.app,
      OWNER.name,
      "SECRET_REASON_",
    ];

    // VENDOR_A via SQL + API
    const vaSqlOverview = await serviceRpc(
      "partner_vendor_finance_overview",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all"],
      ["uuid", "uuid", "text", "text"],
    );
    const vaSqlTxns = await serviceRpc(
      "partner_vendor_finance_list_transactions",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all", null, "all", 1, 100, null, null, null, null],
      ["uuid", "uuid", "text", "text", "text", "text", "integer", "integer", "uuid", "date", "date", "text"],
    );
    const vaSqlMonthly = await serviceRpc(
      "partner_vendor_finance_monthly_report",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, REPORT_MONTH, null, "all", null, null, null],
      ["uuid", "uuid", "text", "text", "text", "uuid", "date", "date"],
    );

    const vaDeps = await makeDepsForPartner(VENDOR_A);
    const vaApiOvRes = await handleGetPartnerFinanceOverview(getReq("/api/partner/finance"), "true", vaDeps);
    const vaApiTxRes = await handleGetPartnerFinanceTransactions(
      getReq("/api/partner/finance/transactions?page=1&page_size=100"),
      "true",
      vaDeps,
    );
    const vaApiMoRes = await handleGetPartnerFinanceMonthlyReport(
      getReq(`/api/partner/finance/monthly?month=${REPORT_MONTH}`),
      "true",
      vaDeps,
    );
    assert.equal(vaApiOvRes.status, 200);
    assert.equal(vaApiTxRes.status, 200);
    assert.equal(vaApiMoRes.status, 200);

    const vaApiOv = (await vaApiOvRes.json()).overview;
    const vaApiTx = (await vaApiTxRes.json()).transactions;
    const vaApiMo = (await vaApiMoRes.json()).report;

    assert.deepEqual(vaApiOv, vaSqlOverview);
    assert.deepEqual(vaApiTx, vaSqlTxns);
    assert.deepEqual(vaApiMo, vaSqlMonthly);

    for (const payload of [vaSqlOverview, vaSqlTxns, vaSqlMonthly, vaApiOv, vaApiTx, vaApiMo]) {
      assertNoFinancePii(payload, [...forbiddenStrings, VENDOR_B.partner_id, VENDOR_B.display_name, "99000000", "44000000", "33000000"]);
    }

    assert.equal(vaApiOv.vendor.vendor_id, VENDOR_A.partner_id);
    assert.equal(vaApiOv.summary.payable_minor, "18000000");
    assert.equal(vaApiOv.summary.sub_ledger_advance_minor, "3000000");
    assert.equal(vaApiOv.summary.shared_advance_balance_minor, "6000000");
    assert.equal(vaApiOv.summary.shared_advance_movement_count, 5);
    assert.equal(vaApiOv.summary.sub_ledger_count, 3);
    assert.equal(vaApiOv.summary.has_any_ledger, true);
    assert.deepEqual(
      vaApiOv.available_projects.map((p) => p.project_id).sort(),
      [PRJ_BOOK3, PRJ_SHARED],
    );

    // VENDOR_B via SQL + API -> sees ONLY VENDOR_B's books & shared advance inside PRJ_SHARED
    const vbDeps = await makeDepsForPartner(VENDOR_B);
    const vbOvRes = await handleGetPartnerFinanceOverview(getReq("/api/partner/finance"), "true", vbDeps);
    const vbTxRes = await handleGetPartnerFinanceTransactions(
      getReq("/api/partner/finance/transactions?page=1&page_size=100"),
      "true",
      vbDeps,
    );
    const vbMoRes = await handleGetPartnerFinanceMonthlyReport(
      getReq(`/api/partner/finance/monthly?month=${REPORT_MONTH}`),
      "true",
      vbDeps,
    );
    assert.equal(vbOvRes.status, 200);
    assert.equal(vbTxRes.status, 200);
    assert.equal(vbMoRes.status, 200);

    const vbOv = (await vbOvRes.json()).overview;
    const vbTx = (await vbTxRes.json()).transactions;
    const vbMo = (await vbMoRes.json()).report;
    for (const payload of [vbOv, vbTx, vbMo]) {
      assertNoFinancePii(payload, [...forbiddenStrings, VENDOR_A.partner_id, VENDOR_A.display_name, PRJ_BOOK3]);
    }
    assert.equal(vbOv.vendor.vendor_id, VENDOR_B.partner_id);
    assert.equal(vbOv.summary.payable_minor, "143000000");
    assert.equal(vbOv.summary.sub_ledger_advance_minor, "0");
    assert.equal(vbOv.summary.shared_advance_balance_minor, "33000000");
    assert.equal(vbOv.summary.sub_ledger_count, 2);
    assert.equal(vbTx.items.length, 3);
    assert.equal(vbMo.totals.closing_payable_minor, "143000000");
    assert.equal(vbMo.rows.length, 2);
  });

  it("T2. Auth, lifecycle & edge cases (SQL + API)", async () => {
    // 2a. VENDOR_A in ACTIVE_MUST_CHANGE_PASSWORD state -> MUST succeed (200)
    await setup.query(
      `update public.partner_accounts
          set account_state = 'ACTIVE_MUST_CHANGE_PASSWORD',
              must_change_password = true,
              password_changed_at = null,
              version = version + 1
        where partner_account_id = $1::uuid`,
      [VENDOR_A.partner_account_id],
    );
    const vaMustChangeDeps = await makeDepsForPartner(VENDOR_A);
    assert.equal((await handleGetPartnerFinanceOverview(getReq("/api/partner/finance"), "true", vaMustChangeDeps)).status, 200);
    assert.equal(
      (await handleGetPartnerFinanceTransactions(getReq("/api/partner/finance/transactions"), "true", vaMustChangeDeps)).status,
      200,
    );
    assert.equal(
      (await handleGetPartnerFinanceMonthlyReport(getReq(`/api/partner/finance/monthly?month=${REPORT_MONTH}`), "true", vaMustChangeDeps)).status,
      200,
    );
    await serviceRpc("partner_account_mark_password_changed", [VENDOR_A.auth_subject, VENDOR_A.app_user_id], ["uuid", "uuid"]);

    // 2b. Collaborator CTV_1 -> allowed on SQL partner_vendor_finance_* with Finance v2 CTV parity (strictly empty CTV ledger)
    const ctvOverview = await serviceRpc(
      "partner_vendor_finance_overview",
      [CTV_1.auth_subject, CTV_1.app_user_id, null, "all"],
      ["uuid", "uuid", "text", "text"],
    );
    assert.equal(ctvOverview.partner.partner_kind, "COLLABORATOR");
    assert.equal(ctvOverview.partner.partner_id, CTV_1.partner_id);
    assert.equal(ctvOverview.summary.has_any_ledger, false);

    // Internal Staff (ACCT_1, OWNER) -> SQL 42501 & API 403 PARTNER_FORBIDDEN
    for (const [label, authSub, appUserId, isPartner] of [
      ["ACCT_1", ACCT_1.auth, ACCT_1.app, false],
      ["OWNER", OWNER.auth, OWNER.app, false],
    ]) {
      for (const [rpcName, rpcArgs, rpcCasts] of [
        ["partner_vendor_finance_overview", [authSub, appUserId, null, "all"], ["uuid", "uuid", "text", "text"]],
        [
          "partner_vendor_finance_list_transactions",
          [authSub, appUserId, null, "all", null, "all", 1, 25, null, null, null, null],
          ["uuid", "uuid", "text", "text", "text", "text", "integer", "integer", "uuid", "date", "date", "text"],
        ],
        [
          "partner_vendor_finance_monthly_report",
          [authSub, appUserId, REPORT_MONTH, null, "all", null, null, null],
          ["uuid", "uuid", "text", "text", "text", "uuid", "date", "date"],
        ],
      ]) {
        const err = await tryServiceRpc(rpcName, rpcArgs, rpcCasts);
        assert.equal(err.ok, false, `${label} must be blocked on ${rpcName}`);
        assert.equal(err.code, "42501");
      }

      const deniedDeps = isPartner
        ? await makeDepsForPartner({ auth_subject: authSub })
        : {
            resolveSession: async () => ({
              actor: {
                ok: true,
                actor: {
                  auth_subject: authSub,
                  app_user_id: appUserId,
                  display_name: label,
                  enabled: true,
                  capabilities: [],
                  scopes: [],
                  self_recruiter_suggestion: null,
                  session: { provider: "supabase", verification: "getUser", authenticated_at: null },
                },
              },
              response_headers: {},
            }),
            repository: createPartnerFinanceRepository(makePartnerSqlRpc()),
          };
      const apiRes = await handleGetPartnerFinanceOverview(getReq("/api/partner/finance"), "true", deniedDeps);
      assert.equal(apiRes.status, 403, `${label} API must return 403`);
      assert.deepEqual(await apiRes.json(), { ok: false, code: "PARTNER_FORBIDDEN" });
    }

    // 2c. Revoked session / mismatched auth_subject / unauthenticated
    const mismatchSql = await tryServiceRpc(
      "partner_vendor_finance_overview",
      [VENDOR_B.auth_subject, VENDOR_A.app_user_id, null, "all"],
      ["uuid", "uuid", "text", "text"],
    );
    assert.equal(mismatchSql.ok, false);
    assert.equal(mismatchSql.code, "42501");

    const nullAuthSql = await tryServiceRpc(
      "partner_vendor_finance_overview",
      [null, VENDOR_A.app_user_id, null, "all"],
      ["uuid", "uuid", "text", "text"],
    );
    assert.equal(nullAuthSql.ok, false);
    assert.equal(nullAuthSql.code, "42501");

    const unauthApi = await handleGetPartnerFinanceOverview(getReq("/api/partner/finance"), "true", {
      resolveSession: async () => ({ actor: { ok: false, reason: "UNAUTHENTICATED" }, response_headers: {} }),
      repository: createPartnerFinanceRepository(makePartnerSqlRpc()),
    });
    assert.equal(unauthApi.status, 401);
    assert.deepEqual(await unauthApi.json(), { ok: false, code: "UNAUTHENTICATED" });

    const revokedApi = await handleGetPartnerFinanceOverview(getReq("/api/partner/finance"), "true", {
      resolveSession: async () => ({ actor: { ok: false, reason: "ACTOR_REVOKED" }, response_headers: {} }),
      repository: createPartnerFinanceRepository(makePartnerSqlRpc()),
    });
    assert.equal(revokedApi.status, 403);
    assert.deepEqual(await revokedApi.json(), { ok: false, code: "ACTOR_NOT_AVAILABLE" });

    // 2d. Inactive vendor (vendors.active = false) & disabled user (direct_entry_app_users.enabled = false)
    const vDeact = await provisionPartner("VENDOR", "VND_DEACT", "Vendor Deactivate Test");
    const vDeactDepsBefore = await makeDepsForPartner(vDeact);
    await serviceRpc(
      "direct_entry_set_vendor_active",
      [OWNER.auth, OWNER.app, vDeact.partner_id, false, 1, "Suspend for T2", nextKey("t2_off")],
      ["uuid", "uuid", "text", "boolean", "integer", "text", "text"],
    );
    const inactiveSql = await tryServiceRpc(
      "partner_vendor_finance_overview",
      [vDeact.auth_subject, vDeact.app_user_id, null, "all"],
      ["uuid", "uuid", "text", "text"],
    );
    assert.equal(inactiveSql.ok, false);
    assert.equal(inactiveSql.code, "42501");
    const inactiveApi = await handleGetPartnerFinanceOverview(getReq("/api/partner/finance"), "true", vDeactDepsBefore);
    assert.equal(inactiveApi.status, 403);

    // Reactivate vendor, then disable direct_entry_app_users.enabled = false directly
    await serviceRpc(
      "direct_entry_set_vendor_active",
      [OWNER.auth, OWNER.app, vDeact.partner_id, true, 2, "Reactivate for T2", nextKey("t2_on")],
      ["uuid", "uuid", "text", "boolean", "integer", "text", "text"],
    );
    await setup.query("update public.direct_entry_app_users set enabled = false where app_user_id = $1::uuid", [
      vDeact.app_user_id,
    ]);
    const disabledSql = await tryServiceRpc(
      "partner_vendor_finance_monthly_report",
      [vDeact.auth_subject, vDeact.app_user_id, REPORT_MONTH, null, "all", null, null, null],
      ["uuid", "uuid", "text", "text", "text", "uuid", "date", "date"],
    );
    assert.equal(disabledSql.ok, false);
    assert.equal(disabledSql.code, "42501");
    const disabledApi = await handleGetPartnerFinanceMonthlyReport(
      getReq(`/api/partner/finance/monthly?month=${REPORT_MONTH}`),
      "true",
      vDeactDepsBefore,
    );
    assert.equal(disabledApi.status, 403);

    // 2e. VENDOR_EMPTY -> zero totals, has_any_ledger: false, empty arrays
    const emptyDeps = await makeDepsForPartner(VENDOR_EMPTY);
    const emptyOv = (await (await handleGetPartnerFinanceOverview(getReq("/api/partner/finance"), "true", emptyDeps)).json())
      .overview;
    assert.deepEqual(emptyOv.summary, {
      payable_minor: "0",
      sub_ledger_advance_minor: "0",
      shared_advance_balance_minor: "0",
      shared_advance_movement_count: 0,
      sub_ledger_count: 0,
      has_any_ledger: false,
      overdue_payable_minor: "0",
      overdue_entry_count: 0,
      total_opening_balance_minor: "0",
      total_period_payable_minor: "0",
      total_period_paid_minor: "0",
    });
    assert.deepEqual(emptyOv.sub_ledgers, []);
    assert.deepEqual(emptyOv.available_projects, []);

    const emptyTx = (
      await (await handleGetPartnerFinanceTransactions(getReq("/api/partner/finance/transactions"), "true", emptyDeps)).json()
    ).transactions;
    assert.deepEqual(emptyTx.items, []);
    assert.equal(emptyTx.pagination.total_count, 0);
    assert.equal(emptyTx.pagination.total_pages, 0);

    const emptyMo = (
      await (
        await handleGetPartnerFinanceMonthlyReport(
          getReq(`/api/partner/finance/monthly?month=${REPORT_MONTH}`),
          "true",
          emptyDeps,
        )
      ).json()
    ).report;
    assert.deepEqual(emptyMo.rows, []);
    assert.deepEqual(emptyMo.legacy_rows, []);
    assert.equal(emptyMo.totals.sub_ledger_count, 0);
    assert.equal(emptyMo.totals.closing_payable_minor, "0");
    assert.equal(emptyMo.totals.closing_advance_minor, "0");
  });

  it("T3. Exact reconciliation with Accountant monthly report, pagination, filters & BigInt precision", async () => {
    const acctReport = await serviceRpc(
      "vendor_finance_get_monthly_report",
      [OWNER.auth, OWNER.app, REPORT_MONTH, null, null, VENDOR_A.partner_id, "all", "VENDOR", null, "all", null, null, null, "partner"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    const partnerReport = await serviceRpc(
      "partner_vendor_finance_monthly_report",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, REPORT_MONTH, null, "all", null, null, null],
      ["uuid", "uuid", "text", "text", "text", "uuid", "date", "date"],
    );

    assert.equal(acctReport.rows.length, 3);
    assert.equal(partnerReport.rows.length, 3);

    // Byte-for-byte reconciliation of EVERY book row between Accountant & Vendor Portal
    const acctByKey = new Map(acctReport.rows.map((r) => [`${r.project_id}|${r.contract_type}`, r]));
    const partnerByKey = new Map(partnerReport.rows.map((r) => [`${r.project_id}|${r.contract_type}`, r]));

    for (const [key, pRow] of partnerByKey.entries()) {
      const aRow = acctByKey.get(key);
      assert.ok(aRow, `Accountant report must contain ${key}`);
      for (const field of [
        "project_id",
        "project_display_name",
        "project_active",
        "contract_type",
        "balance_before_month_minor",
        "opening_payable_in_month_minor",
        "opening_advance_in_month_minor",
        "obligations_in_month_minor",
        "paid_in_month_minor",
        "advanced_in_month_minor",
        "advance_offset_in_month_minor",
        "paid_and_advanced_in_month_minor",
        "net_change_in_month_minor",
        "closing_balance_minor",
        "closing_direction",
        "closing_payable_minor",
        "closing_advance_minor",
        "current_balance_minor",
        "in_month_entry_count",
        "total_entry_count",
      ]) {
        assert.strictEqual(pRow[field], aRow[field], `Mismatch on ${key}.${field}`);
      }
      const openNet =
        BigInt(aRow.balance_before_month_minor) +
        BigInt(aRow.opening_payable_in_month_minor) -
        BigInt(aRow.opening_advance_in_month_minor);
      assert.strictEqual(pRow.opening_payable_minor, openNet > 0n ? openNet.toString() : "0");
      assert.strictEqual(pRow.opening_advance_minor, openNet < 0n ? (-openNet).toString() : "0");
    }

    // Aggregate totals reconciliation (shared keys + sum of accountant rows for opening splits)
    for (const field of [
      "sub_ledger_count",
      "obligations_in_month_minor",
      "paid_in_month_minor",
      "advanced_in_month_minor",
      "advance_offset_in_month_minor",
      "paid_and_advanced_in_month_minor",
      "closing_payable_minor",
      "closing_advance_minor",
    ]) {
      assert.strictEqual(partnerReport.totals[field], acctReport.totals[field], `Mismatch on totals.${field}`);
    }

    const sumBigInt = (fn) => acctReport.rows.reduce((acc, r) => acc + fn(r), 0n).toString();
    assert.strictEqual(
      partnerReport.totals.balance_before_month_payable_minor,
      sumBigInt((r) => (BigInt(r.balance_before_month_minor) > 0n ? BigInt(r.balance_before_month_minor) : 0n)),
    );
    assert.strictEqual(
      partnerReport.totals.balance_before_month_advance_minor,
      sumBigInt((r) => (BigInt(r.balance_before_month_minor) < 0n ? -BigInt(r.balance_before_month_minor) : 0n)),
    );
    assert.strictEqual(
      partnerReport.totals.opening_payable_in_month_minor,
      sumBigInt((r) => BigInt(r.opening_payable_in_month_minor)),
    );
    assert.strictEqual(
      partnerReport.totals.opening_advance_in_month_minor,
      sumBigInt((r) => BigInt(r.opening_advance_in_month_minor)),
    );
    assert.strictEqual(
      partnerReport.totals.opening_payable_minor,
      sumBigInt((r) => {
        const net =
          BigInt(r.balance_before_month_minor) +
          BigInt(r.opening_payable_in_month_minor) -
          BigInt(r.opening_advance_in_month_minor);
        return net > 0n ? net : 0n;
      }),
    );
    assert.strictEqual(
      partnerReport.totals.opening_advance_minor,
      sumBigInt((r) => {
        const net =
          BigInt(r.balance_before_month_minor) +
          BigInt(r.opening_payable_in_month_minor) -
          BigInt(r.opening_advance_in_month_minor);
        return net < 0n ? -net : 0n;
      }),
    );

    // Multi-book non-netting check: Book 1 PAYABLE > 0, Book 2 ADVANCE > 0, Book 3 OPENING_PAYABLE > 0
    const b1 = partnerByKey.get(`${PRJ_SHARED}|SEASONAL`);
    const b2 = partnerByKey.get(`${PRJ_SHARED}|OFFICIAL`);
    const b3 = partnerByKey.get(`${PRJ_BOOK3}|SEASONAL`);
    assert.equal(b1.closing_direction, "PAYABLE");
    assert.equal(b1.closing_payable_minor, "10500000");
    assert.equal(b2.closing_direction, "ADVANCE");
    assert.equal(b2.closing_balance_minor, "-3000000");
    assert.equal(b2.closing_advance_minor, "3000000");
    assert.equal(b3.opening_payable_in_month_minor, "6000000");
    assert.equal(b3.closing_payable_minor, "7500000");
    assert.equal(partnerReport.totals.closing_payable_minor, "18000000");
    assert.equal(partnerReport.totals.closing_advance_minor, "3000000");

    const vaOverview = await serviceRpc(
      "partner_vendor_finance_overview",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all"],
      ["uuid", "uuid", "text", "text"],
    );
    // Migration #362: period metrics identity, period_window, and nonzero-first sorting
    assert.equal(vaOverview.period_window.mode, "all");
    assert.equal(vaOverview.summary.total_opening_balance_minor, "0");
    assert.ok(vaOverview.sub_ledgers.length >= 2);
    for (const sl of vaOverview.sub_ledgers) {
      assert.equal(
        BigInt(sl.opening_balance_minor) + BigInt(sl.period_payable_minor) - BigInt(sl.period_paid_minor),
        BigInt(sl.current_balance_minor),
      );
    }
    // Check default ordering: non-zero books sorted with overdue first, then abs(balance) desc
    const absBalances = vaOverview.sub_ledgers.map((sl) => ({
      bal: BigInt(sl.current_balance_minor),
      abs: BigInt(sl.current_balance_minor) < 0n ? -BigInt(sl.current_balance_minor) : BigInt(sl.current_balance_minor),
      over: BigInt(sl.overdue_payable_minor ?? "0"),
    }));
    for (let i = 1; i < absBalances.length; i += 1) {
      const prev = absBalances[i - 1];
      const cur = absBalances[i];
      if (prev.bal === 0n) assert.equal(cur.bal, 0n, "Zero-balance books must stay after non-zero books");
      else if (cur.bal !== 0n && (prev.over > 0n) === (cur.over > 0n)) {
        assert.ok(prev.abs >= cur.abs, "Non-zero books must be sorted by abs(balance) desc");
      }
    }
    const vaMonthOv = await serviceRpc(
      "partner_vendor_finance_overview",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all", "month", null, REPORT_MONTH, null, null],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "date", "date"],
    );
    assert.equal(vaMonthOv.period_window.mode, "month");
    assert.equal(vaMonthOv.period_window.month, REPORT_MONTH);
    assert.equal(vaOverview.summary.shared_advance_movement_count, 5);
    assert.equal(vaMonthOv.summary.shared_advance_movement_count, 5);
    const vaMidNovOv = await serviceRpc(
      "partner_vendor_finance_overview",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all", "custom", null, null, "2026-11-01", "2026-11-11"],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "date", "date"],
    );
    assert.equal(vaMidNovOv.summary.shared_advance_balance_minor, "10000000");
    assert.equal(vaMidNovOv.summary.shared_advance_movement_count, 3);
    const vaOctOv = await serviceRpc(
      "partner_vendor_finance_overview",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all", "month", null, "2026-10", null, null],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "date", "date"],
    );
    assert.equal(vaOctOv.summary.shared_advance_balance_minor, "0");
    assert.equal(vaOctOv.summary.shared_advance_movement_count, 0);
    for (const sl of vaMonthOv.sub_ledgers) {
      assert.equal(
        BigInt(sl.opening_balance_minor) + BigInt(sl.period_payable_minor) - BigInt(sl.period_paid_minor),
        BigInt(sl.current_balance_minor),
      );
    }
    const vaCurrentOv = await serviceRpc(
      "partner_vendor_finance_overview",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all", "current", null, null, null, null],
      ["uuid", "uuid", "text", "text", "text", "uuid", "text", "date", "date"],
    );
    assert.ok(vaCurrentOv.period_window.mode === "period" || vaCurrentOv.period_window.mode === "month");
    assertNoFinancePii(vaMonthOv, [VENDOR_B.partner_id, VENDOR_B.display_name, ACCT_1.app, CASH_HOLDER.app, OWNER.name]);
    console.log(
      "[T3 Reconciliation Summary]",
      JSON.stringify({
        month: REPORT_MONTH,
        book1_shared_seasonal: {
          before: b1.balance_before_month_minor,
          obligations: b1.obligations_in_month_minor,
          paid: b1.paid_in_month_minor,
          offset: b1.advance_offset_in_month_minor,
          closing: b1.closing_balance_minor,
        },
        book2_shared_official: {
          before: b2.balance_before_month_minor,
          paid: b2.paid_in_month_minor,
          closing: b2.closing_balance_minor,
          closing_advance: b2.closing_advance_minor,
        },
        book3_opening_seasonal: {
          opening_in_month: b3.opening_payable_in_month_minor,
          obligations: b3.obligations_in_month_minor,
          closing: b3.closing_balance_minor,
        },
        shared_advance_balance_minor: vaOverview.summary.shared_advance_balance_minor,
        totals_accountant: acctReport.totals,
        totals_vendor_portal: partnerReport.totals,
      }),
    );

    // Transaction pagination, category filters, reversal flags, and zero duplicate offset entries
    const page1 = await serviceRpc(
      "partner_vendor_finance_list_transactions",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all", null, "all", 1, 3, null, null, null, null],
      ["uuid", "uuid", "text", "text", "text", "text", "integer", "integer", "uuid", "date", "date", "text"],
    );
    const page2 = await serviceRpc(
      "partner_vendor_finance_list_transactions",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all", null, "all", 2, 3, null, null, null, null],
      ["uuid", "uuid", "text", "text", "text", "text", "integer", "integer", "uuid", "date", "date", "text"],
    );
    assert.equal(page1.pagination.total_count, 16);
    assert.equal(page1.pagination.total_pages, 6);
    assert.equal(page1.items.length, 3);
    assert.equal(page2.items.length, 3);
    const p1Ids = new Set(page1.items.map((i) => i.transaction_id));
    assert.equal(page2.items.some((i) => p1Ids.has(i.transaction_id)), false);

    const allTx = await serviceRpc(
      "partner_vendor_finance_list_transactions",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all", null, "all", 1, 100, null, null, null, null],
      ["uuid", "uuid", "text", "text", "text", "text", "integer", "integer", "uuid", "date", "date", "text"],
    );
    assert.equal(
      allTx.items.some((i) => i.transaction_type === "PROJECT_OFFSET_APPLIED"),
      false,
      "PROJECT_OFFSET_APPLIED must be excluded so offset entries are never duplicated",
    );
    assert.equal(
      allTx.items.filter((i) => i.transaction_category === "REVERSAL").length,
      2,
      "Both sub-ledger REVERSAL and shared-advance REVERSAL must appear",
    );
    assert.equal(
      allTx.items.filter((i) => i.is_reversed).length,
      2,
      "Both original reversed rows must have is_reversed=true",
    );
    for (const revItem of allTx.items.filter((i) => i.transaction_category === "REVERSAL")) {
      assert.ok(revItem.reversed_document_no, "REVERSAL row must include reversed_document_no");
    }

    for (const [cat, expectedCount] of [
      ["PAYMENT", 2],
      ["ADVANCE", 2],
      ["OFFSET", 1],
      ["REFUND", 1],
      ["REVERSAL", 2],
    ]) {
      const catRes = await serviceRpc(
        "partner_vendor_finance_list_transactions",
        [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all", null, cat, 1, 25, null, null, null, null],
        ["uuid", "uuid", "text", "text", "text", "text", "integer", "integer", "uuid", "date", "date", "text"],
      );
      assert.equal(catRes.pagination.total_count, expectedCount, `Category ${cat} count`);
      assert.equal(catRes.items.every((i) => i.transaction_category === cat), true);
    }

    // BigInt precision (> Number.MAX_SAFE_INTEGER): 9007199254740995 + 5 = "9007199254741000"
    const bigDeps = await makeDepsForPartner(VENDOR_BIGINT);
    const bigOv = (await (await handleGetPartnerFinanceOverview(getReq("/api/partner/finance"), "true", bigDeps)).json())
      .overview;
    const bigMo = (
      await (
        await handleGetPartnerFinanceMonthlyReport(
          getReq(`/api/partner/finance/monthly?month=${REPORT_MONTH}`),
          "true",
          bigDeps,
        )
      ).json()
    ).report;
    const bigTx = (
      await (await handleGetPartnerFinanceTransactions(getReq("/api/partner/finance/transactions"), "true", bigDeps)).json()
    ).transactions;
    assert.strictEqual(bigOv.summary.payable_minor, "9007199254741000");
    assert.strictEqual(bigMo.totals.obligations_in_month_minor, "9007199254741000");
    assert.strictEqual(bigMo.totals.closing_payable_minor, "9007199254741000");
    assert.strictEqual(bigTx.items.find((i) => i.amount_minor === "9007199254740995")?.amount_minor, "9007199254740995");
  });

  it("T4. Internal finance regression & ACL (anon/authenticated 42501, Vendor blocked from internal RPCs, Accountant works)", async () => {
    for (const role of ["anon", "authenticated"]) {
      for (const [fnName, args, casts] of [
        ["partner_vendor_finance_overview", [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all"], ["uuid", "uuid", "text", "text"]],
        [
          "partner_vendor_finance_list_transactions",
          [VENDOR_A.auth_subject, VENDOR_A.app_user_id, null, "all", null, "all", 1, 25, null, null, null, null],
          ["uuid", "uuid", "text", "text", "text", "text", "integer", "integer", "uuid", "date", "date", "text"],
        ],
        [
          "partner_vendor_finance_monthly_report",
          [VENDOR_A.auth_subject, VENDOR_A.app_user_id, REPORT_MONTH, null, "all", null, null, null],
          ["uuid", "uuid", "text", "text", "text", "uuid", "date", "date"],
        ],
      ]) {
        const res = await tryRoleRpc(role, fnName, args, casts);
        assert.equal(res.ok, false, `${role} must not execute ${fnName}`);
        assert.equal(res.code, "42501");
      }
    }

    // VENDOR_A calling internal vendor_finance_get_vendor / vendor_finance_get_monthly_report -> 42501
    const vendorGetErr = await tryServiceRpc(
      "vendor_finance_get_vendor",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, VENDOR_A.partner_id, null, null, null, null, "VENDOR", null],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text"],
    );
    assert.equal(vendorGetErr.ok, false);
    assert.equal(vendorGetErr.code, "42501");

    const vendorMonthlyErr = await tryServiceRpc(
      "vendor_finance_get_monthly_report",
      [VENDOR_A.auth_subject, VENDOR_A.app_user_id, REPORT_MONTH, null, null, VENDOR_A.partner_id, "all", "VENDOR", null, "all", null, null, null, "partner"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    assert.equal(vendorMonthlyErr.ok, false);
    assert.equal(vendorMonthlyErr.code, "42501");

    // Internal Accountant (ACCT_1) still reads vendor_finance_get_vendor & vendor_finance_get_monthly_report normally
    const acctVendor = await serviceRpc(
      "vendor_finance_get_vendor",
      [ACCT_1.auth, ACCT_1.app, VENDOR_A.partner_id, PRJ_SHARED, null, null, null, "VENDOR", null],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text"],
    );
    assert.equal(acctVendor.vendor.vendor_id, VENDOR_A.partner_id);
    assert.equal(acctVendor.sub_ledgers.length, 3);
    assert.equal(acctVendor.selected_sub_ledger.project_id, PRJ_SHARED);

    const acctMonthly = await serviceRpc(
      "vendor_finance_get_monthly_report",
      [ACCT_1.auth, ACCT_1.app, REPORT_MONTH, PRJ_SHARED, null, VENDOR_A.partner_id, "all", "VENDOR", null, "all", null, null, null, "partner"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    assert.equal(acctMonthly.rows.length, 2);
  });
});
