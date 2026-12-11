/**
 * Finance v2 Period-Close & CTV/Vendor Concurrency Suite — Real PostgreSQL 18.
 *
 * Tests multi-connection concurrency & Lock DAG ordering:
 *   1. Parallel `finance_close_accounting_period` vs `vendor_finance_record_entry` (and reverse/SA fund/combo):
 *      zero deadlocks (`40P01`), every call either commits before close OR fails cleanly with `FINANCE_PERIOD_CLOSED` (`P0001`).
 *   2. Parallel `finance_create_accounting_period` with overlapping dates: strictly 1 succeeds, 1 fails with `23505`.
 *   3. Parallel `finance_close_accounting_period` with same `expected_version`: strictly 1 succeeds, 1 fails with `PT409`.
 *   4. Parallel writes on SAME Vendor + CTV sharing identical partner code: contiguous sequences `1..N`, zero cross-contamination.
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
const PRJ_ID = "prj_finv2_conc";
const VENDOR_CODE = "VND_CONC_01";
const CTV_CODE = "CTV_CONC_01";

let seq = 1;
function nextUuid() {
  return `98600000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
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
async function connect(port, appName) {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database: "postgres",
    application_name: appName,
  });
  await client.connect();
  return client;
}
async function runRpcOnClient(client, fnName, args = [], casts = []) {
  const placeholders = args
    .map((_, i) => (casts[i] ? `$${i + 1}::${casts[i]}` : `$${i + 1}`))
    .join(", ");
  await client.query("begin; set local statement_timeout = '15s'; set local role service_role");
  try {
    const res = await client.query(`select public.${fnName}(${placeholders}) as data`, args);
    await client.query("commit");
    return { ok: true, data: res.rows[0]?.data };
  } catch (err) {
    await client.query("rollback").catch(() => {});
    return { ok: false, code: err?.code ?? "ERR", message: err?.message ?? String(err) };
  }
}

const HAS_PG18 = Boolean(binary("initdb") && binary("pg_ctl"));

describe("Finance v2 — Period-Close & CTV Concurrency (PG18)", { skip: !HAS_PG18 }, () => {
  let tmpDir = null;
  let pgData = null;
  let port = null;
  let pgCtl = null;
  let started = false;
  let setup = null;
  const clients = [];

  let OWNER = null;
  let ACCT = null;

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "fin-v2-conc-"));
    pgData = path.join(tmpDir, "pgdata");
    port = await freePort();

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "-E", "UTF8"], { ignoreOutput: true });
    runBin(pgCtl, ["-D", pgData, "-o", `-p ${port} -h 127.0.0.1 -k ""`, "-w", "start"], { ignoreOutput: true });
    started = true;

    setup = await connect(port, "fin_v2_conc_setup");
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
      loadConfig: async () => ({ databaseUrl, projectRef: "pg18finv2conc", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
    });

    const { rows: depts } = await setup.query(
      "select department_id::text, system_key from public.organization_departments where is_active = true",
    );
    const deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
    const { rows: grps } = await setup.query(
      "select group_id::text, code from public.authz_user_groups where active = true",
    );
    const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));
    const authToday = (await setup.query("select public.direct_entry_authorization_date()::text as today")).rows[0].today;

    OWNER = { auth: nextUuid(), app: nextUuid() };
    ACCT = { auth: nextUuid(), app: nextUuid() };
    await setup.query("insert into auth.users (id, email) values ($1::uuid, 'owner@c.vn'), ($2::uuid, 'acct@c.vn')", [
      OWNER.auth,
      ACCT.auth,
    ]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, 'Conc Owner', true, true, 1),
              ($3::uuid, $4::uuid, 'Conc Accountant', true, true, 1)`,
      [OWNER.app, OWNER.auth, ACCT.app, ACCT.auth],
    );
    await setup.query(
      `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
       values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed Owner', true, 'PROTECTED_OWNER_ADMIN')`,
      [grpByCode.SYSTEM_ADMIN, OWNER.app],
    );
    const acctPid = nextUuid();
    await setup.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
       values ($1::uuid, 'EMP-CONC-ACCT', 'Conc Accountant', '2025-01-01', 'ACTIVE', 1)`,
      [acctPid],
    );
    await setup.query(
      `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed link')`,
      [ACCT.app, acctPid],
    );
    await setup.query(
      `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
       values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed dept')`,
      [acctPid, deptByKey.ACCOUNTING],
    );
    const kAcctMem = nextUuid();
    const acctRes = await runRpcOnClient(
      setup,
      "org_department_assign_accounting_member",
      [OWNER.auth, OWNER.app, ACCT.app, 0, authToday, "Assign acct", kAcctMem, sha256(kAcctMem)],
      ["uuid", "uuid", "uuid", "integer", "date", "text", "uuid", "text"],
    );
    assert.equal(acctRes.ok, true, JSON.stringify(acctRes));

    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active, version)
       values ($1, 'Concurrency Project', true, 1)`,
      [PRJ_ID],
    );
    const paK = nextUuid();
    const paRes = await runRpcOnClient(
      setup,
      "vendor_finance_assign_project_accountant_admin",
      [OWNER.auth, OWNER.app, PRJ_ID, ACCT.app, 0, authToday, "Assign PA", paK, sha256(paK)],
      ["uuid", "uuid", "text", "uuid", "integer", "date", "text", "uuid", "text"],
    );
    assert.equal(paRes.ok, true, JSON.stringify(paRes));

    const kv = await runRpcOnClient(
      setup,
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, VENDOR_CODE, "Conc Vendor", "2025-01-01", "Seed V", `v_${nextUuid()}`, null, null, "VAT"],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text", "text", "text", "text"],
    );
    assert.equal(kv.ok, true, JSON.stringify(kv));
    const kc = await runRpcOnClient(
      setup,
      "direct_entry_create_collaborator",
      [OWNER.auth, OWNER.app, 0, CTV_CODE, "Conc CTV", "Seed CTV", `c_${nextUuid()}`, null, null, "TNCN"],
      ["uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(kc.ok, true, JSON.stringify(kc));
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

  it("1. Concurrent overlapping period creates: strictly 1 succeeds, 1 fails with 23505", async () => {
    const c1 = await connect(port, "conc_create_1");
    const c2 = await connect(port, "conc_create_2");
    clients.push(c1, c2);

    const k1 = nextUuid();
    const k2 = nextUuid();
    const [r1, r2] = await Promise.all([
      runRpcOnClient(
        c1,
        "finance_create_accounting_period",
        [OWNER.auth, OWNER.app, "RACE_P1", "Race Period 1", "2026-10-01", "2026-10-31", k1, sha256(k1)],
        ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
      ),
      runRpcOnClient(
        c2,
        "finance_create_accounting_period",
        [OWNER.auth, OWNER.app, "RACE_P2", "Race Period 2", "2026-10-15", "2026-11-15", k2, sha256(k2)],
        ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
      ),
    ]);

    const okCount = [r1, r2].filter((r) => r.ok).length;
    const dupCount = [r1, r2].filter((r) => !r.ok && r.code === "23505").length;
    assert.equal(okCount, 1, `Expected 1 success, got: ${JSON.stringify([r1, r2])}`);
    assert.equal(dupCount, 1, `Expected 1 overlap error, got: ${JSON.stringify([r1, r2])}`);
  });

  it("2. Concurrent period close vs period close (optimistic version lock) + concurrent record_entry race (zero deadlocks)", async () => {
    const pCreateK = nextUuid();
    const created = await runRpcOnClient(
      setup,
      "finance_create_accounting_period",
      [OWNER.auth, OWNER.app, "CONC_DEC", "Conc Dec 2026", "2026-12-01", "2026-12-31", pCreateK, sha256(pCreateK)],
      ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
    );
    assert.equal(created.ok, true, JSON.stringify(created));
    const periodId = created.data.period.period_id;

    // 2a. Race close vs 6 concurrent record_entry writes on 2026-12-10
    const workerClients = await Promise.all(
      Array.from({ length: 7 }, (_, idx) => connect(port, `conc_race_${idx}`)),
    );
    clients.push(...workerClients);

    const closeK = nextUuid();
    const ops = [
      runRpcOnClient(
        workerClients[0],
        "finance_close_accounting_period",
        [OWNER.auth, OWNER.app, periodId, 1, "Close race", closeK, sha256(closeK)],
        ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
      ),
      ...workerClients.slice(1).map((c, idx) => {
        const ek = nextUuid();
        const kind = idx % 2 === 0 ? "COLLABORATOR" : "VENDOR";
        const pid = kind === "COLLABORATOR" ? CTV_CODE : VENDOR_CODE;
        return runRpcOnClient(
          c,
          "vendor_finance_record_entry",
          [ACCT.auth, ACCT.app, null, PRJ_ID, "OFFICIAL", "DEBT_RECORDED", "100000", "2026-12-10", `Race ${idx}`, ek, sha256(ek), kind, pid, null, null],
          ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"],
        );
      }),
    ];

    const raceResults = await Promise.all(ops);
    assert.equal(raceResults[0].ok, true, `Close failed: ${JSON.stringify(raceResults[0])}`);
    for (const wRes of raceResults.slice(1)) {
      assert.notEqual(wRes.code, "40P01", "Must NEVER deadlock under Lock DAG");
      if (!wRes.ok) {
        assert.equal(wRes.code, "P0001");
        assert.match(wRes.message, /FINANCE_PERIOD_CLOSED/);
      }
    }

    // Reopen to test double-close version race
    const reopenK = nextUuid();
    const reopened = await runRpcOnClient(
      setup,
      "finance_reopen_accounting_period",
      [OWNER.auth, OWNER.app, periodId, 2, "Reopen for version race", reopenK, sha256(reopenK)],
      ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );
    assert.equal(reopened.ok, true);

    const cClose1 = await connect(port, "conc_dclose_1");
    const cClose2 = await connect(port, "conc_dclose_2");
    clients.push(cClose1, cClose2);
    const ck1 = nextUuid();
    const ck2 = nextUuid();
    const [dc1, dc2] = await Promise.all([
      runRpcOnClient(cClose1, "finance_close_accounting_period", [OWNER.auth, OWNER.app, periodId, 3, "Close A", ck1, sha256(ck1)], ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"]),
      runRpcOnClient(cClose2, "finance_close_accounting_period", [OWNER.auth, OWNER.app, periodId, 3, "Close B", ck2, sha256(ck2)], ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"]),
    ]);
    assert.equal([dc1, dc2].filter((r) => r.ok).length, 1);
    assert.equal([dc1, dc2].filter((r) => !r.ok && r.code === "PT409").length, 1);
  });

  it("3. Concurrent Vendor + CTV writes keep contiguous disjoint sequences", async () => {
    const conns = await Promise.all(Array.from({ length: 8 }, (_, i) => connect(port, `conc_seq_${i}`)));
    clients.push(...conns);

    const writes = conns.map((c, idx) => {
      const ek = nextUuid();
      const kind = idx < 4 ? "COLLABORATOR" : "VENDOR";
      const pid = kind === "COLLABORATOR" ? CTV_CODE : VENDOR_CODE;
      return runRpcOnClient(
        c,
        "vendor_finance_record_entry",
        [ACCT.auth, ACCT.app, null, PRJ_ID, "SEASONAL", "DEBT_RECORDED", "250000", "2027-01-05", `Seq ${idx}`, ek, sha256(ek), kind, pid, "2027-01-25", null],
        ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"],
      );
    });
    const res = await Promise.all(writes);
    for (const r of res) {
      assert.equal(r.ok, true, `Write failed: ${JSON.stringify(r)}`);
    }

    const { rows: seqRows } = await setup.query(
      `select partner_kind, array_agg(vendor_sequence order by vendor_sequence asc) as seqs,
              max(balance_after_minor)::text as closing
         from public.vendor_finance_entries
        where contract_type = 'SEASONAL'
          and coalesce(vendor_id, collaborator_id) in ($1, $2)
        group by partner_kind
        order by partner_kind`,
      [VENDOR_CODE, CTV_CODE],
    );
    assert.equal(seqRows.length, 2);
    for (const r of seqRows) {
      assert.deepEqual(r.seqs.map(Number), [1, 2, 3, 4]);
      assert.equal(r.closing, "1000000");
    }
  });

  it("4. Concurrent finance_close_accounting_period(Jan) vs backdated vendor_finance_record_entry(Dec 2026) serializes deterministically", async () => {
    // Reopen Conc Dec 2026 (left CLOSED at v4 by test 2) so Dec 2026 is OPEN while Jan 2027 is being closed
    const listRes = await runRpcOnClient(setup, "finance_list_accounting_periods", [OWNER.auth, OWNER.app, "all"], ["uuid", "uuid", "text"]);
    assert.equal(listRes.ok, true);
    const decPeriod = listRes.data.periods.find((p) => p.period_code === "2026-12" && p.label === "Conc Dec 2026");
    assert.ok(decPeriod);
    const rkDec = nextUuid();
    const reopenDec = await runRpcOnClient(
      setup,
      "finance_reopen_accounting_period",
      [OWNER.auth, OWNER.app, decPeriod.period_id, decPeriod.version, "Reopen Dec for Jan close race", rkDec, sha256(rkDec)],
      ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
    );
    assert.equal(reopenDec.ok, true, JSON.stringify(reopenDec));

    const pkJan = nextUuid();
    const janCreated = await runRpcOnClient(
      setup,
      "finance_create_accounting_period",
      [OWNER.auth, OWNER.app, "CONC_JAN", "Conc Jan 2027", "2027-01-01", "2027-01-31", pkJan, sha256(pkJan)],
      ["uuid", "uuid", "text", "text", "date", "date", "uuid", "text"],
    );
    assert.equal(janCreated.ok, true, JSON.stringify(janCreated));
    const janPeriod = janCreated.data.period;

    // Seed clean baseline partner for deterministic snapshot comparison
    const raceVendorCode = "VND_CONC_BACK";
    const kv = await runRpcOnClient(
      setup,
      "direct_entry_create_vendor",
      [OWNER.auth, OWNER.app, 0, raceVendorCode, "Conc Backdate Vendor", "2025-01-01", "Seed backdate vendor", `v_${nextUuid()}`, null, null, "VAT"],
      ["uuid", "uuid", "integer", "text", "text", "date", "text", "text", "text", "text", "text"],
    );
    assert.equal(kv.ok, true, JSON.stringify(kv));

    const cClose = await connect(port, "conc_jan_close");
    const cWrite = await connect(port, "conc_dec_backdate");
    clients.push(cClose, cWrite);

    const kCloseJan = nextUuid();
    const kBackWrite = nextUuid();
    const [closeRes, writeRes] = await Promise.all([
      runRpcOnClient(
        cClose,
        "finance_close_accounting_period",
        [OWNER.auth, OWNER.app, janPeriod.period_id, janPeriod.version, "Close Jan race", kCloseJan, sha256(kCloseJan)],
        ["uuid", "uuid", "uuid", "integer", "text", "uuid", "text"],
      ),
      runRpcOnClient(
        cWrite,
        "vendor_finance_record_entry",
        [ACCT.auth, ACCT.app, null, PRJ_ID, "OFFICIAL", "DEBT_RECORDED", "350000", "2026-12-20", "Backdate Dec race", kBackWrite, sha256(kBackWrite), "VENDOR", raceVendorCode, null, null],
        ["uuid", "uuid", "text", "text", "text", "text", "text", "date", "text", "uuid", "text", "text", "text", "date", "text"],
      ),
    ]);

    assert.equal(closeRes.ok, true, `Jan close failed: ${JSON.stringify(closeRes)}`);
    assert.notEqual(writeRes.code, "40P01", "Must NEVER deadlock");

    const janReport = await runRpcOnClient(
      setup,
      "vendor_finance_get_monthly_report",
      [OWNER.auth, OWNER.app, null, PRJ_ID, null, raceVendorCode, "all", "VENDOR", raceVendorCode, "all", janPeriod.period_id, null, null, "partner"],
      ["uuid", "uuid", "text", "text", "uuid", "text", "text", "text", "text", "text", "uuid", "date", "date", "text"],
    );
    assert.equal(janReport.ok, true, JSON.stringify(janReport));

    if (writeRes.ok) {
      assert.equal(janReport.data.rows[0].opening_payable_minor, "350000");
      assert.equal(janReport.data.totals.closing_payable_minor, "350000");
    } else {
      assert.equal(writeRes.code, "P0001");
      assert.match(writeRes.message, /FINANCE_PERIOD_CLOSED/);
      assert.equal(janReport.data.rows.length, 0);
      assert.equal(janReport.data.totals.closing_payable_minor, "0");
    }
  });
});
