/**
 * HRP Staff Profile Phase 1 — Schema, External Account Isolation & OCC Guard Suite
 * (Real ephemeral PostgreSQL 18, LC_COLLATE='C').
 *
 * Pure ESM (runs under plain `node --test`).
 * Verifies:
 *   (a) Vendor partner, CTV partner, and Worker Portal accounts are excluded from
 *       `org_department_list_user_directory_admin` & `direct_entry_list_app_users_admin`,
 *       rejected in `org_department_get_user_directory_entry_admin`,
 *       `org_department_link_account_person_admin`, `org_department_create_person_admin`,
 *       and raw `organization_account_person_links` trigger guard.
 *   (b) 1:1 open link invariant + historical link preservation across account swaps
 *       and re-hire (`ACTIVE` -> `INACTIVE` -> `ACTIVE`).
 *   (c) `hrp_profile_update_fields_admin` updates & clears (`NULL`) all 4 fields,
 *       validates malformed inputs (`ORG_VALIDATION_ERROR` / `PT400`), records immutable
 *       `before_snapshot`/`after_snapshot` in `organization_department_audit_events`,
 *       enforces Full Admin triple (`42501`), enforces OCC `VERSION_CONFLICT` (`PT409`)
 *       under real concurrent edits, and supports exact idempotent replay +
 *       `IDEMPOTENCY_CONFLICT` fingerprint mismatch rejection.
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
  auth: "a8100000-0000-4000-8000-000000000001",
  app: "a8100000-0000-4000-8000-000000000002",
  email: "owner.hrp.p1@hrpartner.vn",
  name: "HRP Phase1 Owner",
};
const NON_ADMIN = {
  auth: "a8100000-0000-4000-8000-000000000011",
  app: "a8100000-0000-4000-8000-000000000012",
  email: "staff.nonadmin.p1@hrpartner.vn",
  name: "HRP NonAdmin Staff",
};

let seq = 1;
function nextUuid() {
  return `a8110000-0000-4000-8000-${String(seq++).padStart(12, "0")}`;
}
function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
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
async function connect(port, appName = "hrp_p1_test") {
  const client = new Client({
    host: "127.0.0.1",
    port,
    user: "postgres",
    database: "postgres",
    application_name: appName,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  return client;
}

describe("HRP Staff Profile Phase 1 — Schema, External Isolation & OCC Guard (PG18)", () => {
  const clients = [];
  let tmpDir = "";
  let pgData = "";
  let pgLog = "";
  let pgCtl = null;
  let port = 0;
  let started = false;
  let setup = null;

  let deptByKey = {};
  let internalUnlinked = null;
  let vendorPartner = null;
  let ctvPartner = null;
  let workerPortalAcc = null;

  async function roleRpcOn(client, role, fn, args, casts) {
    const placeholders = args.map((_, i) => `$${i + 1}::${casts[i]}`).join(", ");
    await client.query("begin");
    try {
      await client.query("set local statement_timeout = '15s'");
      await client.query(`set local role ${role}`);
      const { rows } = await client.query(`select public.${fn}(${placeholders}) as res`, args);
      await client.query("commit");
      return rows[0].res;
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  }
  async function serviceRpc(fn, args, casts) {
    return roleRpcOn(setup, "service_role", fn, args, casts);
  }
  async function tryRoleRpc(role, fn, args, casts) {
    try {
      return { ok: true, data: await roleRpcOn(setup, role, fn, args, casts) };
    } catch (err) {
      return { ok: false, code: err?.code ?? "ERR", message: err?.message ?? String(err) };
    }
  }
  async function tryServiceRpc(fn, args, casts) {
    return tryRoleRpc("service_role", fn, args, casts);
  }

  async function seedInternalAccount(emailPrefix, displayName) {
    const authId = nextUuid();
    const appId = nextUuid();
    const email = `${emailPrefix}@hrpartner.vn`;
    await setup.query("insert into auth.users(id, email) values ($1::uuid, $2)", [authId, email]);
    await setup.query(
      `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
       values ($1::uuid, $2::uuid, $3, true, true, 1)`,
      [appId, authId, displayName],
    );
    return { auth: authId, app: appId, email, loginId: emailPrefix.toLowerCase(), name: displayName };
  }

  async function seedPartnerAccount({ kind, code, displayName }) {
    const canonical = code.toLowerCase();
    const acc = await seedInternalAccount(canonical, displayName);
    if (kind === "VENDOR") {
      await setup.query(
        `insert into public.vendors (vendor_id, display_name, active, version)
         values ($1, $2, true, 1)`,
        [code, displayName],
      );
      await setup.query(
        `update public.partner_accounts
            set app_user_id = $1::uuid,
                username = $2,
                account_state = 'ACTIVE',
                activated_at = now(),
                must_change_password = false
          where vendor_id = $3`,
        [acc.app, canonical, code],
      );
    } else {
      await setup.query(
        `insert into public.collaborators (collaborator_id, display_name, active, version)
         values ($1, $2, true, 1)`,
        [code, displayName],
      );
      await setup.query(
        `update public.partner_accounts
            set app_user_id = $1::uuid,
                username = $2,
                account_state = 'ACTIVE',
                activated_at = now(),
                must_change_password = false
          where collaborator_id = $3`,
        [acc.app, canonical, code],
      );
    }
    return acc;
  }

  async function seedWorkerPortalAccount({ cccd, displayName }) {
    const loginCode = `nld_${sha256(`worker:${cccd}`).slice(0, 32)}`;
    const acc = await seedInternalAccount(loginCode, displayName);
    await setup.query(
      `insert into public.worker_accounts (
         cccd_normalized, cccd_last4, internal_login_code, app_user_id,
         display_name, account_state, activated_at
       ) values ($1, right($1, 4), $2, $3::uuid, $4, 'ACTIVE', now())`,
      [cccd, loginCode, acc.app, displayName],
    );
    return acc;
  }

  async function createPerson({ code, fullName, deptId = null, accountRef = null, expectedAccountVersion = null }) {
    const idemp = nextUuid();
    return serviceRpc(
      "org_department_create_person_admin",
      [
        OWNER.auth,
        OWNER.app,
        code,
        fullName,
        "2026-01-15",
        deptId,
        accountRef,
        expectedAccountVersion,
        null,
        `Create ${code}`,
        idemp,
        sha256(`create:${code}:${accountRef ?? "none"}:${idemp}`),
      ],
      ["uuid", "uuid", "text", "text", "date", "uuid", "uuid", "integer", "uuid", "text", "uuid", "text"],
    );
  }

  before(async () => {
    const initdb = binary("initdb");
    pgCtl = binary("pg_ctl");
    assert.ok(initdb && pgCtl, "PostgreSQL 18 initdb and pg_ctl binaries are required");

    tmpDir = await mkdtemp(path.join(os.tmpdir(), "hrp-p1-db-"));
    pgData = path.join(tmpDir, "data");
    pgLog = path.join(tmpDir, "pg.log");

    runBin(initdb, ["-D", pgData, "-U", "postgres", "-A", "trust", "--encoding=UTF8", "--locale=C"], {
      ignoreOutput: true,
    });
    port = await freePort();
    runBin(
      pgCtl,
      [
        "-D",
        pgData,
        "-l",
        pgLog,
        "-o",
        `-F -h 127.0.0.1 -p ${port} ${process.platform === "win32" ? "" : '-k "" '}-c deadlock_timeout=100ms -c log_min_messages=warning`,
        "-w",
        "start",
      ],
      { ignoreOutput: true },
    );
    started = true;

    setup = await connect(port, "hrp_p1_setup");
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
      loadConfig: async () => ({ databaseUrl, projectRef: "hrpp1", usesPooler: false }),
      createClient: (url) => new Client({ connectionString: url }),
      log: () => {},
      errorLog: (m) => console.error(m),
    });

    await setup.query("begin");
    try {
      const { rows: depts } = await setup.query(
        "select department_id::text, system_key from public.organization_departments where is_active = true",
      );
      deptByKey = Object.fromEntries(depts.map((d) => [d.system_key, d.department_id]));
      const { rows: grps } = await setup.query(
        "select group_id::text, code from public.authz_user_groups where active = true",
      );
      const grpByCode = Object.fromEntries(grps.map((g) => [g.code, g.group_id]));

      for (const u of [OWNER, NON_ADMIN]) {
        await setup.query("insert into auth.users(id, email) values ($1::uuid, $2)", [u.auth, u.email]);
        await setup.query(
          `insert into public.direct_entry_app_users (app_user_id, auth_subject, display_name, enabled, authz_managed, version)
           values ($1::uuid, $2::uuid, $3, true, true, 1)`,
          [u.app, u.auth, u.name],
        );
      }

      const ownerPersonId = nextUuid();
      await setup.query(
        `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version)
         values ($1::uuid, 'EMP-HRP-OWNER', $2, '2025-01-01', 'ACTIVE', 1)`,
        [ownerPersonId, OWNER.name],
      );
      await setup.query(
        `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed owner link')`,
        [OWNER.app, ownerPersonId],
      );
      await setup.query(
        `insert into public.organization_person_department_memberships (person_id, department_id, started_at, reason)
         values ($1::uuid, $2::uuid, '2025-01-01T00:00:00Z', 'Seed owner dept')`,
        [ownerPersonId, deptByKey.MANAGEMENT_BOD],
      );
      await setup.query(
        `insert into public.authz_user_group_members (group_id, app_user_id, source_kind, reason, is_protected, protected_reason)
         values ($1::uuid, $2::uuid, 'ADMIN_ASSIGNMENT', 'Seed HRP Phase1 Owner', true, 'PROTECTED_OWNER_ADMIN')`,
        [grpByCode.SYSTEM_ADMIN, OWNER.app],
      );

      internalUnlinked = await seedInternalAccount("internal.unlinked.p1", "Internal Unlinked HRP");
      vendorPartner = await seedPartnerAccount({
        kind: "VENDOR",
        code: "VND_P1_EXT",
        displayName: "External Vendor Isolation",
      });
      ctvPartner = await seedPartnerAccount({
        kind: "COLLABORATOR",
        code: "CTV_P1_EXT",
        displayName: "External CTV Isolation",
      });
      workerPortalAcc = await seedWorkerPortalAccount({
        cccd: "001095001122",
        displayName: "External Worker Isolation",
      });

      await setup.query("commit");
    } catch (err) {
      await setup.query("rollback").catch(() => {});
      throw err;
    }
  });

  after(async () => {
    for (const c of clients) {
      await c.end().catch(() => {});
    }
    if (started && pgCtl) {
      spawnSync(pgCtl, ["-D", pgData, "-m", "immediate", "stop"], { stdio: "ignore", windowsHide: true });
    }
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });

  it("enforces nullable Phase 1 columns without fake defaults and strict RPC ACL", async () => {
    const { rows: cols } = await setup.query(
      `select column_name, data_type, is_nullable, column_default
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'organization_persons'
          and column_name in ('phone', 'contact_email', 'address', 'job_title')
        order by column_name`,
    );
    assert.deepEqual(
      cols,
      ["address", "contact_email", "job_title", "phone"].map((column_name) => ({
        column_name,
        data_type: "text",
        is_nullable: "YES",
        column_default: null,
      })),
    );

    const { rows: [ownerRow] } = await setup.query(
      `select phone, contact_email, address, job_title
         from public.organization_persons
        where employee_code = 'EMP-HRP-OWNER'`,
    );
    assert.deepEqual(ownerRow, { phone: null, contact_email: null, address: null, job_title: null });

    const { rows: [acl] } = await setup.query(
      `select pg_catalog.has_function_privilege('service_role', oid, 'EXECUTE') as svc,
              pg_catalog.has_function_privilege('authenticated', oid, 'EXECUTE') as auth,
              pg_catalog.has_function_privilege('anon', oid, 'EXECUTE') as anon,
              pg_catalog.has_function_privilege('public', oid, 'EXECUTE') as pub
         from pg_catalog.pg_proc
        where oid = 'public.hrp_profile_update_fields_admin(uuid,uuid,uuid,integer,text,text,text,text,text,text)'::regprocedure`,
    );
    assert.deepEqual(acl, { svc: true, auth: false, anon: false, pub: false });

    const authCall = await tryRoleRpc(
      "authenticated",
      "hrp_profile_update_fields_admin",
      [OWNER.auth, OWNER.app, nextUuid(), 1, null, null, null, null, "Denied", "acl-key-1"],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(authCall.ok, false);
    assert.equal(authCall.code, "42501");
  });

  it("(a) strictly isolates Vendor, CTV, and Worker Portal accounts from internal directory, account list, detail lookup, and person linking", async () => {
    const externalAccounts = [
      { label: "VENDOR", acc: vendorPartner },
      { label: "COLLABORATOR", acc: ctvPartner },
      { label: "WORKER_PORTAL", acc: workerPortalAcc },
    ];
    const externalIds = new Set(externalAccounts.map((x) => x.acc.app));

    // 1. org_department_list_user_directory_admin excludes all 3 external types
    const dirAll = await serviceRpc(
      "org_department_list_user_directory_admin",
      [OWNER.auth, OWNER.app, null, "all", "all", "all", null, null, 1, 100],
      ["uuid", "uuid", "text", "text", "text", "text", "uuid", "timestamptz", "integer", "integer"],
    );
    const dirAccountRefs = new Set(dirAll.entries.map((e) => e.account_ref).filter(Boolean));
    assert.equal(dirAccountRefs.has(OWNER.app), true);
    assert.equal(dirAccountRefs.has(NON_ADMIN.app), true);
    assert.equal(dirAccountRefs.has(internalUnlinked.app), true);
    for (const extId of externalIds) {
      assert.equal(dirAccountRefs.has(extId), false, `Directory must exclude external account ${extId}`);
    }
    assert.equal(dirAll.total, 3);
    assert.equal(dirAll.summary.total_all, 3);

    // Search directly by external name/login in directory returns 0 rows
    for (const { label, acc } of externalAccounts) {
      const byName = await serviceRpc(
        "org_department_list_user_directory_admin",
        [OWNER.auth, OWNER.app, acc.name, "all", "all", "all", null, null, 1, 25],
        ["uuid", "uuid", "text", "text", "text", "text", "uuid", "timestamptz", "integer", "integer"],
      );
      assert.equal(byName.total, 0, `${label} must not appear in directory search by name`);

      const byLogin = await serviceRpc(
        "org_department_list_user_directory_admin",
        [OWNER.auth, OWNER.app, acc.loginId, "all", "all", "all", null, null, 1, 25],
        ["uuid", "uuid", "text", "text", "text", "text", "uuid", "timestamptz", "integer", "integer"],
      );
      assert.equal(byLogin.total, 0, `${label} must not appear in directory search by login`);
    }

    // 2. direct_entry_list_app_users_admin excludes all 3 external types
    const accList = await serviceRpc(
      "direct_entry_list_app_users_admin",
      [OWNER.auth, OWNER.app, null, "all", 1, 100],
      ["uuid", "uuid", "text", "text", "integer", "integer"],
    );
    const listedRefs = new Set(accList.accounts.map((a) => a.account_ref));
    assert.equal(listedRefs.has(OWNER.app), true);
    assert.equal(listedRefs.has(NON_ADMIN.app), true);
    assert.equal(listedRefs.has(internalUnlinked.app), true);
    for (const extId of externalIds) {
      assert.equal(listedRefs.has(extId), false, `direct_entry_list_app_users_admin must exclude ${extId}`);
    }
    assert.equal(accList.total, 3);

    for (const { label, acc } of externalAccounts) {
      const foundExt = await serviceRpc(
        "direct_entry_list_app_users_admin",
        [OWNER.auth, OWNER.app, acc.name, "all", 1, 25],
        ["uuid", "uuid", "text", "text", "integer", "integer"],
      );
      assert.equal(foundExt.total, 0, `${label} must not appear in direct_entry_list_app_users_admin search`);
    }

    // 3. org_department_get_user_directory_entry_admin rejects external accounts fail-closed
    const okInternal = await serviceRpc(
      "org_department_get_user_directory_entry_admin",
      [OWNER.auth, OWNER.app, null, internalUnlinked.app, null],
      ["uuid", "uuid", "uuid", "uuid", "timestamptz"],
    );
    assert.equal(okInternal.entry.record_kind, "UNLINKED_ACCOUNT");
    assert.equal(okInternal.entry.account_ref, internalUnlinked.app);

    const missingAcc = await tryServiceRpc(
      "org_department_get_user_directory_entry_admin",
      [OWNER.auth, OWNER.app, null, nextUuid(), null],
      ["uuid", "uuid", "uuid", "uuid", "timestamptz"],
    );
    assert.equal(missingAcc.ok, false);
    assert.equal(missingAcc.code, "P0002");
    assert.match(missingAcc.message, /USER_DIRECTORY_ENTRY_NOT_FOUND/);

    for (const { label, acc } of externalAccounts) {
      const detailRes = await tryServiceRpc(
        "org_department_get_user_directory_entry_admin",
        [OWNER.auth, OWNER.app, null, acc.app, null],
        ["uuid", "uuid", "uuid", "uuid", "timestamptz"],
      );
      assert.equal(detailRes.ok, false, `${label} direct directory detail lookup must fail closed`);
      assert.equal(detailRes.code, "P0002");
      assert.match(detailRes.message, /TARGET_ACCOUNT_NOT_FOUND/);
    }

    // 4. org_department_link_account_person_admin & org_department_create_person_admin reject external accounts
    const created = await createPerson({
      code: "EMP-ISO-TARGET",
      fullName: "Target Person Isolation",
      deptId: deptByKey.RECRUITMENT,
    });
    const personId = created.person.person_id;

    for (const { label, acc } of externalAccounts) {
      const linkKey = nextUuid();
      const linkRes = await tryServiceRpc(
        "org_department_link_account_person_admin",
        [
          OWNER.auth,
          OWNER.app,
          acc.app,
          personId,
          1,
          1,
          null,
          `Attempt link ${label}`,
          linkKey,
          sha256(`link:${acc.app}:${personId}:${linkKey}`),
        ],
        ["uuid", "uuid", "uuid", "uuid", "integer", "integer", "uuid", "text", "uuid", "text"],
      );
      assert.equal(linkRes.ok, false, `${label} link must be rejected`);
      assert.equal(linkRes.code, "PT409");
      assert.match(linkRes.message, /EXTERNAL_ACCOUNT_FORBIDDEN/);

      const createKey = nextUuid();
      const createRes = await tryServiceRpc(
        "org_department_create_person_admin",
        [
          OWNER.auth,
          OWNER.app,
          `EMP-EXT-${label}`,
          `Should Fail ${label}`,
          "2026-01-15",
          deptByKey.RECRUITMENT,
          acc.app,
          1,
          null,
          `Attempt create with ${label}`,
          createKey,
          sha256(`create-ext:${label}:${createKey}`),
        ],
        ["uuid", "uuid", "text", "text", "date", "uuid", "uuid", "integer", "uuid", "text", "uuid", "text"],
      );
      assert.equal(createRes.ok, false, `${label} create-with-account must be rejected`);
      assert.equal(createRes.code, "PT409");
      assert.match(createRes.message, /EXTERNAL_ACCOUNT_FORBIDDEN/);

      // DB-level trigger also blocks direct insert
      await assert.rejects(
        () =>
          setup.query(
            `insert into public.organization_account_person_links (app_user_id, person_id, started_at, reason)
             values ($1::uuid, $2::uuid, now(), 'Direct trigger probe')`,
            [acc.app, personId],
          ),
        (err) => err?.code === "PT409" && /EXTERNAL_ACCOUNT_FORBIDDEN/.test(err.message),
      );
    }
  });

  it("(b) enforces 1:1 open link invariant and preserves historical links across account swap and INACTIVE -> ACTIVE re-hire", async () => {
    const accA = await seedInternalAccount("swap.acc.a", "Swap Account A");
    const accB = await seedInternalAccount("swap.acc.b", "Swap Account B");
    const accC = await seedInternalAccount("swap.acc.c", "Swap Account C");

    const p1Res = await createPerson({
      code: "EMP-SWAP-01",
      fullName: "Nguyen Van Swap",
      deptId: deptByKey.RECRUITMENT,
    });
    const p2Res = await createPerson({
      code: "EMP-SWAP-02",
      fullName: "Tran Thi Other",
      deptId: deptByKey.RECRUITMENT,
    });
    const p1Id = p1Res.person.person_id;
    const p2Id = p2Res.person.person_id;

    // Set Phase 1 fields on p1 so we also verify they survive swap & re-hire untouched
    const p1Edited = await serviceRpc(
      "hrp_profile_update_fields_admin",
      [OWNER.auth, OWNER.app, p1Id, 1, "0901234567", "swap01@hrpartner.vn", "Ha Noi", "Recruiter", "Initial contact", "swap-init-fields"],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    let p1Ver = p1Edited.version;
    assert.equal(p1Ver, 2);

    // 1. Link Account A -> Person 1
    const linkAKey = nextUuid();
    const linkA = await serviceRpc(
      "org_department_link_account_person_admin",
      [OWNER.auth, OWNER.app, accA.app, p1Id, 1, p1Ver, null, "Link A", linkAKey, sha256(`linkA:${linkAKey}`)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "integer", "uuid", "text", "uuid", "text"],
    );
    p1Ver = linkA.person_version;
    const accAVer = linkA.account_version;

    // 2. 1:1 invariant: linking Account B to already-linked Person 1 fails
    const dupPersonKey = nextUuid();
    const dupPersonRes = await tryServiceRpc(
      "org_department_link_account_person_admin",
      [OWNER.auth, OWNER.app, accB.app, p1Id, 1, p1Ver, null, "Dup person link", dupPersonKey, sha256(`dp:${dupPersonKey}`)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "integer", "uuid", "text", "uuid", "text"],
    );
    assert.equal(dupPersonRes.ok, false);
    assert.equal(dupPersonRes.code, "PT409");
    assert.match(dupPersonRes.message, /ACCOUNT_OR_PERSON_ALREADY_LINKED/);

    // 3. 1:1 invariant: linking already-linked Account A to Person 2 fails
    const dupAccKey = nextUuid();
    const dupAccRes = await tryServiceRpc(
      "org_department_link_account_person_admin",
      [OWNER.auth, OWNER.app, accA.app, p2Id, accAVer, 1, null, "Dup account link", dupAccKey, sha256(`da:${dupAccKey}`)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "integer", "uuid", "text", "uuid", "text"],
    );
    assert.equal(dupAccRes.ok, false);
    assert.equal(dupAccRes.code, "PT409");
    assert.match(dupAccRes.message, /ACCOUNT_OR_PERSON_ALREADY_LINKED/);

    // 4. Swap Account A -> Account B
    const unlinkAKey = nextUuid();
    const unlinkA = await serviceRpc(
      "org_department_unlink_account_person_admin",
      [OWNER.auth, OWNER.app, accA.app, accAVer, p1Ver, linkA.link.link_id, "Swap away from A", unlinkAKey, sha256(`ua:${unlinkAKey}`)],
      ["uuid", "uuid", "uuid", "integer", "integer", "uuid", "text", "uuid", "text"],
    );
    p1Ver = unlinkA.person_version;

    const linkBKey = nextUuid();
    const linkB = await serviceRpc(
      "org_department_link_account_person_admin",
      [OWNER.auth, OWNER.app, accB.app, p1Id, 1, p1Ver, null, "Link replacement B", linkBKey, sha256(`lb:${linkBKey}`)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "integer", "uuid", "text", "uuid", "text"],
    );
    p1Ver = linkB.person_version;
    const accBVer = linkB.account_version;

    // 5. Offboard (INACTIVE) -> unlink B -> verify linking while INACTIVE fails -> Re-hire (ACTIVE) -> link C
    const unlinkBKey = nextUuid();
    const unlinkB = await serviceRpc(
      "org_department_unlink_account_person_admin",
      [OWNER.auth, OWNER.app, accB.app, accBVer, p1Ver, linkB.link.link_id, "Offboarding unlink B", unlinkBKey, sha256(`ub:${unlinkBKey}`)],
      ["uuid", "uuid", "uuid", "integer", "integer", "uuid", "text", "uuid", "text"],
    );
    p1Ver = unlinkB.person_version;

    const deactKey = nextUuid();
    const deactRes = await serviceRpc(
      "org_department_update_person_admin",
      [OWNER.auth, OWNER.app, p1Id, p1Ver, "EMP-SWAP-01", "Nguyen Van Swap", "2026-01-15", "INACTIVE", "Resigned", deactKey, sha256(`deact:${deactKey}`)],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "date", "text", "text", "uuid", "text"],
    );
    p1Ver = deactRes.person.version;
    assert.equal(deactRes.person.status, "INACTIVE");

    const inactiveLinkKey = nextUuid();
    const inactiveLinkRes = await tryServiceRpc(
      "org_department_link_account_person_admin",
      [OWNER.auth, OWNER.app, accC.app, p1Id, 1, p1Ver, null, "Cannot link inactive", inactiveLinkKey, sha256(`il:${inactiveLinkKey}`)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "integer", "uuid", "text", "uuid", "text"],
    );
    assert.equal(inactiveLinkRes.ok, false);
    assert.equal(inactiveLinkRes.code, "PT409");
    assert.match(inactiveLinkRes.message, /PERSON_INACTIVE/);

    const rehireKey = nextUuid();
    const rehireRes = await serviceRpc(
      "org_department_update_person_admin",
      [OWNER.auth, OWNER.app, p1Id, p1Ver, "EMP-SWAP-01", "Nguyen Van Swap", "2026-01-15", "ACTIVE", "Re-hired", rehireKey, sha256(`rehire:${rehireKey}`)],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "date", "text", "text", "uuid", "text"],
    );
    p1Ver = rehireRes.person.version;
    assert.equal(rehireRes.person.status, "ACTIVE");

    const linkCKey = nextUuid();
    const linkC = await serviceRpc(
      "org_department_link_account_person_admin",
      [OWNER.auth, OWNER.app, accC.app, p1Id, 1, p1Ver, null, "Re-hire link C", linkCKey, sha256(`lc:${linkCKey}`)],
      ["uuid", "uuid", "uuid", "uuid", "integer", "integer", "uuid", "text", "uuid", "text"],
    );
    assert.equal(linkC.link.account_ref, accC.app);

    // Verify all 3 links (2 closed historical + 1 open active) preserved in DB & directory detail
    const { rows: links } = await setup.query(
      `select app_user_id::text, ended_at is null as is_open, ended_reason
         from public.organization_account_person_links
        where person_id = $1::uuid
        order by started_at asc, link_id asc`,
      [p1Id],
    );
    assert.equal(links.length, 3);
    assert.deepEqual(
      links.map((r) => ({ app: r.app_user_id, is_open: r.is_open })),
      [
        { app: accA.app, is_open: false },
        { app: accB.app, is_open: false },
        { app: accC.app, is_open: true },
      ],
    );

    const detail = await serviceRpc(
      "org_department_get_user_directory_entry_admin",
      [OWNER.auth, OWNER.app, p1Id, null, null],
      ["uuid", "uuid", "uuid", "uuid", "timestamptz"],
    );
    assert.equal(detail.entry.account_ref, accC.app);
    assert.equal(detail.entry.link_history.length, 3);

    // Phase 1 contact fields survived swap + re-hire untouched
    const { rows: [p1Row] } = await setup.query(
      "select phone, contact_email, address, job_title from public.organization_persons where person_id = $1::uuid",
      [p1Id],
    );
    assert.deepEqual(p1Row, {
      phone: "0901234567",
      contact_email: "swap01@hrpartner.vn",
      address: "Ha Noi",
      job_title: "Recruiter",
    });
  });

  it("(c) hrp_profile_update_fields_admin validates fields, updates/clears, writes immutable audit trail, enforces Full Admin authz, OCC concurrency & idempotency", async () => {
    const created = await createPerson({
      code: "EMP-PROF-01",
      fullName: "Le Thi Profile",
      deptId: deptByKey.RECRUITMENT,
    });
    const personId = created.person.person_id;

    // 1. Non-admin / wrong mapping / external actor rejected (42501)
    for (const [label, authSub, appId] of [
      ["non-admin", NON_ADMIN.auth, NON_ADMIN.app],
      ["wrong-mapping", nextUuid(), OWNER.app],
      ["vendor-external", vendorPartner.auth, vendorPartner.app],
      ["worker-external", workerPortalAcc.auth, workerPortalAcc.app],
    ]) {
      const denied = await tryServiceRpc(
        "hrp_profile_update_fields_admin",
        [authSub, appId, personId, 1, "0912345678", null, null, null, "Denied attempt", `auth-${label}`],
        ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
      );
      assert.equal(denied.ok, false, `${label} must be denied`);
      assert.equal(denied.code, "42501");
    }

    // 2. Malformed inputs rejected with ORG_VALIDATION_ERROR / PT400
    const badCases = [
      ["short phone", [personId, 1, "0912345", null, null, null, "Bad phone", "val-1"]],
      ["alpha phone", [personId, 1, "09123456abc", null, null, null, "Bad phone", "val-2"]],
      ["phone newline", [personId, 1, "09123456\n", null, null, null, "Bad phone", "val-3"]],
      ["bad email no @", [personId, 1, null, "invalid-email", null, null, "Bad email", "val-4"]],
      ["bad email no dot", [personId, 1, null, "user@domain", null, null, "Bad email", "val-5"]],
      ["bad email space", [personId, 1, null, "user name@domain.vn", null, null, "Bad email", "val-6"]],
      ["address ctrl char", [personId, 1, null, null, "123 Street\x07", null, "Bad addr", "val-7"]],
      ["address too long", [personId, 1, null, null, "a".repeat(401), null, "Bad addr", "val-8"]],
      ["job_title too long", [personId, 1, null, null, null, "j".repeat(121), "Bad title", "val-9"]],
      ["blank reason", [personId, 1, "0912345678", null, null, null, "   ", "val-10"]],
      ["blank idem key", [personId, 1, "0912345678", null, null, null, "Valid reason", "   "]],
      ["idem key too long", [personId, 1, "0912345678", null, null, null, "Valid reason", "k".repeat(129)]],
      ["version < 1", [personId, 0, "0912345678", null, null, null, "Valid reason", "val-13"]],
      ["no-digit phone", [personId, 1, "--------", null, null, null, "Bad phone", "val-14"]],
    ];
    for (const [label, tailArgs] of badCases) {
      const res = await tryServiceRpc(
        "hrp_profile_update_fields_admin",
        [OWNER.auth, OWNER.app, ...tailArgs],
        ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
      );
      assert.equal(res.ok, false, `Expected validation rejection for ${label}`);
      assert.equal(res.code, "PT400", `Expected PT400 for ${label}, got ${res.code}`);
      assert.match(res.message, /ORG_VALIDATION_ERROR/);
    }

    // 3. Missing person rejected with PERSON_NOT_FOUND / PT404
    const missingRes = await tryServiceRpc(
      "hrp_profile_update_fields_admin",
      [OWNER.auth, OWNER.app, nextUuid(), 1, "0912345678", null, null, null, "Missing person", "missing-p1"],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.code, "PT404");
    assert.match(missingRes.message, /PERSON_NOT_FOUND/);

    // 4. Update all 4 fields (trimmed) + verify immutable audit event before/after snapshots
    const setKey = "hrp-p1-set-fields-001";
    const setRes = await serviceRpc(
      "hrp_profile_update_fields_admin",
      [
        OWNER.auth,
        OWNER.app,
        personId,
        1,
        "  +84 (091) 234-5678  ",
        "  le.profile@hrpartner.vn  ",
        "  123 Le Loi, Q1, TP.HCM  ",
        "  Chuyen vien tuyen dung  ",
        "  Cap nhat thong tin lien he  ",
        setKey,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(setRes.replayed, false);
    assert.equal(setRes.person_id, personId);
    assert.equal(setRes.version, 2);
    assert.equal(setRes.phone, "+84 (091) 234-5678");
    assert.equal(setRes.contact_email, "le.profile@hrpartner.vn");
    assert.equal(setRes.address, "123 Le Loi, Q1, TP.HCM");
    assert.equal(setRes.job_title, "Chuyen vien tuyen dung");
    assert.ok(typeof setRes.updated_at === "string" && setRes.updated_at.endsWith("Z"));
    assert.ok(typeof setRes.audit_event_id === "string" && setRes.audit_event_id.length === 36);

    const { rows: [audit1] } = await setup.query(
      `select action, target_person_id::text, actor_user_id::text, reason, before_snapshot, after_snapshot
         from public.organization_department_audit_events
        where audit_event_id = $1::uuid`,
      [setRes.audit_event_id],
    );
    assert.equal(audit1.action, "PERSON_UPDATED");
    assert.equal(audit1.target_person_id, personId);
    assert.equal(audit1.actor_user_id, OWNER.app);
    assert.equal(audit1.reason, "Cap nhat thong tin lien he");
    assert.equal(audit1.before_snapshot.version, 1);
    assert.equal(audit1.before_snapshot.phone, null);
    assert.equal(audit1.before_snapshot.contact_email, null);
    assert.equal(audit1.before_snapshot.address, null);
    assert.equal(audit1.before_snapshot.job_title, null);
    assert.equal(audit1.after_snapshot.version, 2);
    assert.equal(audit1.after_snapshot.phone, "+84 (091) 234-5678");
    assert.equal(audit1.after_snapshot.contact_email, "le.profile@hrpartner.vn");
    assert.equal(audit1.after_snapshot.address, "123 Le Loi, Q1, TP.HCM");
    assert.equal(audit1.after_snapshot.job_title, "Chuyen vien tuyen dung");

    // Audit row is immutable (UPDATE and DELETE both blocked)
    await assert.rejects(
      () =>
        setup.query(
          "update public.organization_department_audit_events set reason = 'tampered' where audit_event_id = $1::uuid",
          [setRes.audit_event_id],
        ),
    );
    await assert.rejects(
      () =>
        setup.query(
          "delete from public.organization_department_audit_events where audit_event_id = $1::uuid",
          [setRes.audit_event_id],
        ),
    );

    // 5. Exact idempotent replay returns cached payload without bumping version or adding audit row
    const replayRes = await serviceRpc(
      "hrp_profile_update_fields_admin",
      [
        OWNER.auth,
        OWNER.app,
        personId,
        1,
        "+84 (091) 234-5678",
        "le.profile@hrpartner.vn",
        "123 Le Loi, Q1, TP.HCM",
        "Chuyen vien tuyen dung",
        "Cap nhat thong tin lien he",
        setKey,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(replayRes.replayed, true);
    assert.equal(replayRes.version, 2);
    assert.equal(replayRes.audit_event_id, setRes.audit_event_id);

    // 6. Fingerprint mismatch on same idempotency key is rejected (IDEMPOTENCY_CONFLICT / PT409)
    const mismatchRes = await tryServiceRpc(
      "hrp_profile_update_fields_admin",
      [
        OWNER.auth,
        OWNER.app,
        personId,
        1,
        "0988777666",
        "le.profile@hrpartner.vn",
        "123 Le Loi, Q1, TP.HCM",
        "Chuyen vien tuyen dung",
        "Cap nhat thong tin lien he",
        setKey,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(mismatchRes.ok, false);
    assert.equal(mismatchRes.code, "PT409");
    assert.match(mismatchRes.message, /IDEMPOTENCY_CONFLICT/);

    // 7. Clear all 4 fields via blank strings & NULL -> all stored as NULL with audit trail
    const clearKey = nextUuid(); // also verifies UUID idempotency keys work directly
    const clearRes = await serviceRpc(
      "hrp_profile_update_fields_admin",
      [OWNER.auth, OWNER.app, personId, 2, "", "   ", null, "  ", "Clear unverified fields", clearKey],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(clearRes.replayed, false);
    assert.equal(clearRes.version, 3);
    assert.equal(clearRes.phone, null);
    assert.equal(clearRes.contact_email, null);
    assert.equal(clearRes.address, null);
    assert.equal(clearRes.job_title, null);

    const { rows: [audit2] } = await setup.query(
      "select before_snapshot, after_snapshot from public.organization_department_audit_events where audit_event_id = $1::uuid",
      [clearRes.audit_event_id],
    );
    assert.equal(audit2.before_snapshot.phone, "+84 (091) 234-5678");
    assert.equal(audit2.after_snapshot.phone, null);
    assert.equal(audit2.after_snapshot.contact_email, null);
    assert.equal(audit2.after_snapshot.address, null);
    assert.equal(audit2.after_snapshot.job_title, null);

    // 8. Real concurrent OCC race on 2 separate PG connections: exactly 1 wins, 1 gets VERSION_CONFLICT (PT409), 0 deadlocks
    const c1 = await connect(port, "hrp_p1_race_1");
    const c2 = await connect(port, "hrp_p1_race_2");
    clients.push(c1, c2);

    const raceArgs1 = [OWNER.auth, OWNER.app, personId, 3, "0901111111", "r1@hrpartner.vn", "Addr 1", "Title 1", "Race 1", "race-occ-1"];
    const raceArgs2 = [OWNER.auth, OWNER.app, personId, 3, "0902222222", "r2@hrpartner.vn", "Addr 2", "Title 2", "Race 2", "race-occ-2"];
    const casts = ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"];

    const [s1, s2] = await Promise.allSettled([
      roleRpcOn(c1, "service_role", "hrp_profile_update_fields_admin", raceArgs1, casts),
      roleRpcOn(c2, "service_role", "hrp_profile_update_fields_admin", raceArgs2, casts),
    ]);
    const wins = [s1, s2].filter((s) => s.status === "fulfilled");
    const losses = [s1, s2].filter((s) => s.status === "rejected");
    assert.equal(wins.length, 1, "Exactly one concurrent OCC writer must win");
    assert.equal(losses.length, 1, "Exactly one concurrent OCC writer must lose");
    assert.equal(wins[0].value.version, 4);
    assert.equal(losses[0].reason?.code, "PT409");
    assert.match(losses[0].reason?.message ?? "", /VERSION_CONFLICT/);

    // 9. Concurrent exact replay with identical idempotency key serializes cleanly (0 errors, version stays 5)
    const sameReplayArgs = [OWNER.auth, OWNER.app, personId, 4, "0905555555", "r5@hrpartner.vn", "Addr 5", "Title 5", "Concurrent Replay", "race-idem-same"];
    const [r1, r2] = await Promise.all([
      roleRpcOn(c1, "service_role", "hrp_profile_update_fields_admin", sameReplayArgs, casts),
      roleRpcOn(c2, "service_role", "hrp_profile_update_fields_admin", sameReplayArgs, casts),
    ]);
    assert.equal(r1.version, 5);
    assert.equal(r2.version, 5);
    assert.equal(r1.audit_event_id, r2.audit_event_id);
    assert.deepEqual([r1.replayed, r2.replayed].sort(), [false, true]);
  });

  it("(d) non-admin ACTIVE linked user can self-edit all 4 fields with default reason, while INACTIVE/unlinked/cross-person are blocked with 42501 before PT404", async () => {
    const otherCreated = await createPerson({
      code: "EMP-OTHER-P1",
      fullName: "Other Target Staff",
      deptId: deptByKey.RECRUITMENT,
    });
    const otherPersonId = otherCreated.person.person_id;

    // 1. Unlinked internal non-admin is rejected with 42501 even for nonexistent personId (before PT404)
    for (const [label, targetId] of [
      ["unlinked-other", otherPersonId],
      ["unlinked-nonexistent", nextUuid()],
    ]) {
      const denied = await tryServiceRpc(
        "hrp_profile_update_fields_admin",
        [
          internalUnlinked.auth,
          internalUnlinked.app,
          targetId,
          1,
          "0912345678",
          null,
          null,
          null,
          "",
          `unlinked-${label}`,
        ],
        ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
      );
      assert.equal(denied.ok, false, `${label} must be denied`);
      assert.equal(denied.code, "42501");
      assert.match(denied.message, /FORBIDDEN/);
    }

    // 2. Link NON_ADMIN to an ACTIVE person
    const selfCreated = await createPerson({
      code: "EMP-SELF-P1",
      fullName: "Self Editable Staff",
      deptId: deptByKey.RECRUITMENT,
      accountRef: NON_ADMIN.app,
      expectedAccountVersion: 1,
    });
    const selfPersonId = selfCreated.person.person_id;

    // Cross-person and nonexistent person attempts by linked non-admin fail with 42501 BEFORE PT404
    for (const [label, targetId] of [
      ["cross-person", otherPersonId],
      ["nonexistent", nextUuid()],
    ]) {
      const denied = await tryServiceRpc(
        "hrp_profile_update_fields_admin",
        [NON_ADMIN.auth, NON_ADMIN.app, targetId, 1, "0912345678", null, null, null, "", `self-${label}`],
        ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
      );
      assert.equal(denied.ok, false, `${label} must be denied`);
      assert.equal(denied.code, "42501");
      assert.match(denied.message, /FORBIDDEN/);
    }

    // 3. Non-admin ACTIVE self-edit updates all 4 fields with blank reason -> default reason recorded
    const selfEditKey = "hrp-p1-self-edit-001";
    const selfRes = await serviceRpc(
      "hrp_profile_update_fields_admin",
      [
        NON_ADMIN.auth,
        NON_ADMIN.app,
        selfPersonId,
        1,
        "  0987654321  ",
        "  self.nonadmin@hrpartner.vn  ",
        "  456 Nguyen Trai, Ha Noi  ",
        "  Chuyen vien tuyen dung  ",
        "   ",
        selfEditKey,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(selfRes.replayed, false);
    assert.equal(selfRes.version, 2);
    assert.equal(selfRes.phone, "0987654321");
    assert.equal(selfRes.contact_email, "self.nonadmin@hrpartner.vn");
    assert.equal(selfRes.address, "456 Nguyen Trai, Ha Noi");
    assert.equal(selfRes.job_title, "Chuyen vien tuyen dung");

    const { rows: [selfAudit] } = await setup.query(
      `select action, actor_user_id::text, target_person_id::text, reason
         from public.organization_department_audit_events
        where audit_event_id = $1::uuid`,
      [selfRes.audit_event_id],
    );
    assert.equal(selfAudit.action, "PERSON_UPDATED");
    assert.equal(selfAudit.actor_user_id, NON_ADMIN.app);
    assert.equal(selfAudit.target_person_id, selfPersonId);
    assert.equal(selfAudit.reason, "Tự cập nhật thông tin cá nhân");

    // Idempotent replay with null reason matches default reason fingerprint
    const selfReplay = await serviceRpc(
      "hrp_profile_update_fields_admin",
      [
        NON_ADMIN.auth,
        NON_ADMIN.app,
        selfPersonId,
        1,
        "0987654321",
        "self.nonadmin@hrpartner.vn",
        "456 Nguyen Trai, Ha Noi",
        "Chuyen vien tuyen dung",
        null,
        selfEditKey,
      ],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(selfReplay.replayed, true);
    assert.equal(selfReplay.audit_event_id, selfRes.audit_event_id);

    // 4. Deactivate person -> self-edit blocked with 42501 FORBIDDEN
    const deactSelfKey = nextUuid();
    await serviceRpc(
      "org_department_update_person_admin",
      [OWNER.auth, OWNER.app, selfPersonId, 2, "EMP-SELF-P1", "Self Editable Staff", "2026-01-15", "INACTIVE", "Offboarded", deactSelfKey, sha256(`deact:${deactSelfKey}`)],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "date", "text", "text", "uuid", "text"],
    );

    const inactiveSelfRes = await tryServiceRpc(
      "hrp_profile_update_fields_admin",
      [NON_ADMIN.auth, NON_ADMIN.app, selfPersonId, 3, "0987654321", null, null, null, "", "self-inactive-1"],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    assert.equal(inactiveSelfRes.ok, false);
    assert.equal(inactiveSelfRes.code, "42501");
    assert.match(inactiveSelfRes.message, /FORBIDDEN/);
  });

  it("(e) T-PHONE-01..04: recruitment_post_get_context actor_phone, server manager_phone override on create/update, and live sync from organization_persons", async () => {
    const pmLinked = await seedInternalAccount("pm.phone.linked", "App User PM Linked");
    const pmUnlinked = await seedInternalAccount("pm.phone.unlinked", "App User PM Unlinked");
    const pmLinkedRecId = nextUuid();
    const pmUnlinkedRecId = nextUuid();

    await setup.query(
      `insert into public.recruiters (recruiter_id, display_name, active) values
        ($1::uuid, 'Recruiter PM Linked', true),
        ($2::uuid, 'Recruiter PM Unlinked', true)`,
      [pmLinkedRecId, pmUnlinkedRecId],
    );
    await setup.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values
        ($1::uuid, 'hrp', '2025-01-01', true),
        ($2::uuid, 'hrp', '2025-01-01', true)`,
      [pmLinkedRecId, pmUnlinkedRecId],
    );
    await setup.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values
        ($1::uuid, $2::uuid, true, '2025-01-01', true),
        ($3::uuid, $4::uuid, true, '2025-01-01', true)`,
      [pmLinked.app, pmLinkedRecId, pmUnlinked.app, pmUnlinkedRecId],
    );
    await setup.query(
      `insert into public.direct_entry_projects (project_id, display_name, active)
       values ('PRJ_RP_PHONE', 'Project Phone Sync', true) on conflict do nothing`,
    );
    await setup.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current) values
        ('PRJ_RP_PHONE', $1::uuid, '2025-01-01', true),
        ('PRJ_RP_PHONE', $2::uuid, '2025-01-01', true)`,
      [pmLinkedRecId, pmUnlinkedRecId],
    );
    await setup.query(
      `insert into public.direct_entry_labor_types (labor_type_key, display_name, reporting_key, sort_order, active)
       values ('CHINH_THUC', 'Chính thức', 'chinh_thuc', 10, true) on conflict do nothing`,
    );
    const { rows: [activeParkRow] } = await setup.query(
      `select ip.industrial_park_id::text as id
         from public.industrial_parks ip
         join public.administrative_provinces ap on ap.province_id = ip.province_id
        where ip.active = true and ap.active = true
        order by ip.industrial_park_code asc
        limit 1`,
    );
    assert.ok(activeParkRow?.id, "Expected at least one seeded active industrial park");
    const parkId = activeParkRow.id;

    const pmPersonCreated = await createPerson({
      code: "EMP-RP-PHONE",
      fullName: "Hồ sơ Nhân sự PM",
      deptId: deptByKey.RECRUITMENT,
      accountRef: pmLinked.app,
      expectedAccountVersion: 1,
    });
    const pmPersonId = pmPersonCreated.person.person_id;

    // 1. Unlinked PM & Linked PM with phone = null -> actor_phone = null
    const ctxUnlinked = await serviceRpc(
      "recruitment_post_get_context",
      [pmUnlinked.auth, pmUnlinked.app],
      ["uuid", "uuid"],
    );
    assert.equal(ctxUnlinked.actor_phone, null);
    const ctxLinkedNull = await serviceRpc(
      "recruitment_post_get_context",
      [pmLinked.auth, pmLinked.app],
      ["uuid", "uuid"],
    );
    assert.equal(ctxLinkedNull.actor_phone, null);

    // 2. Self-edit phone in organization_persons -> actor_phone populated
    await serviceRpc(
      "hrp_profile_update_fields_admin",
      [pmLinked.auth, pmLinked.app, pmPersonId, 1, "0911222333", null, null, null, "", "rp-phone-set-1"],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    const ctxLinkedPhone = await serviceRpc(
      "recruitment_post_get_context",
      [pmLinked.auth, pmLinked.app],
      ["uuid", "uuid"],
    );
    assert.equal(ctxLinkedPhone.actor_phone, "0911222333");

    const makeContent = (generalOverrides = {}) => ({
      general: {
        customer_name: "Công ty TNHH Điện tử Việt Hàn",
        investment_origin: "Hàn Quốc",
        manufacturing_industry: "Sản xuất linh kiện điện tử",
        job_description: "Lắp ráp và kiểm tra ngoại quan linh kiện điện tử",
        environment_types: ["CLEAN_ROOM"],
        work_postures: ["SITTING"],
        shift_pattern: "TWO_SHIFTS",
        shift_details: null,
        manager_name: "Trần Quản Lý",
        manager_phone: "0912345678",
        labor_type_keys: ["CHINH_THUC"],
        supply_schedule_text: "Tuyển liên tục",
        expected_headcount: 50,
        ...generalOverrides,
      },
      candidate: {
        age_min: 18,
        age_max: 40,
        gender_requirement: "ANY",
        education_requirement: "SECONDARY",
        experience_required: false,
        experience_details: null,
        accept_former_customer_workers: true,
        entry_assessment_text: "Phỏng vấn trực tiếp",
        other_requirements_text: null,
      },
      compensation: {
        base_salary_vnd: "6000000",
        base_salary_conditions: "Đủ 26 công",
        attendance_bonus_vnd: null,
        attendance_bonus_conditions: null,
        living_allowance_vnd: null,
        living_allowance_conditions: null,
        seniority_allowance_vnd: null,
        seniority_allowance_conditions: null,
        eyesight_allowance_vnd: null,
        eyesight_allowance_conditions: null,
        other_allowance_text: null,
        average_income_min_vnd: "9000000",
        average_income_max_vnd: "12000000",
        salary_payment_schedule: "Ngày 10 hàng tháng",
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
        ppe_provided: false,
        ppe_details: null,
        other_benefits: null,
      },
      documents: {
        require_original_cccd_and_copy: true,
        require_certified_resume: false,
        require_health_certificate_within_6_months: false,
        require_photo_3x4: false,
        require_degree_or_certificate: false,
        require_social_insurance_book: false,
        require_other_documents: false,
        other_documents_text: null,
      },
    });

    // 3. recruitment_post_create overrides spoofed manager_phone with DB actor_phone & prioritizes organization_persons.full_name
    const createPayload = {
      project_id: "PRJ_RP_PHONE",
      industrial_park_id: parkId,
      ...makeContent({ manager_name: "Spoof Name", manager_phone: "0999000111" }),
    };
    const created = await serviceRpc(
      "recruitment_post_create",
      [pmLinked.auth, pmLinked.app, JSON.stringify(createPayload), nextUuid()],
      ["uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(created.post.general.manager_phone, "0911222333");
    assert.equal(created.post.created_by_display_name, "Hồ sơ Nhân sự PM");

    // 4. recruitment_post_update ignores spoofed manager_phone from client
    const updatePayload = makeContent({
      customer_name: "Khách hàng đã cập nhật",
      manager_phone: "0988777666",
    });
    const updated = await serviceRpc(
      "recruitment_post_update",
      [pmLinked.auth, pmLinked.app, created.post.brief_id, 1, JSON.stringify(updatePayload), nextUuid()],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(updated.changed, true);
    assert.equal(updated.post.general.manager_phone, "0911222333");

    // 5. Live sync: when organization_persons.phone changes to 0944555666, reads immediately project 0944555666
    await serviceRpc(
      "hrp_profile_update_fields_admin",
      [pmLinked.auth, pmLinked.app, pmPersonId, 2, "0944555666", null, null, null, "", "rp-phone-set-2"],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    const ctxAfter = await serviceRpc(
      "recruitment_post_get_context",
      [pmLinked.auth, pmLinked.app],
      ["uuid", "uuid"],
    );
    assert.equal(ctxAfter.actor_phone, "0944555666");

    const fetched = await serviceRpc(
      "recruitment_post_get",
      [pmLinked.auth, pmLinked.app, created.post.brief_id],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(fetched.post.general.manager_phone, "0944555666");

    const listed = await serviceRpc(
      "recruitment_post_list_with_facets",
      [pmLinked.auth, pmLinked.app, "PRJ_RP_PHONE", null, null, null, null, null, null, null, 10],
      ["uuid", "uuid", "text", "uuid", "uuid", "text", "date", "date", "text", "text", "integer"],
    );
    assert.equal(listed.items[0].general.manager_phone, "0944555666");

    const syncedUpdate = await serviceRpc(
      "recruitment_post_update",
      [pmLinked.auth, pmLinked.app, created.post.brief_id, 2, JSON.stringify(updatePayload), nextUuid()],
      ["uuid", "uuid", "uuid", "integer", "jsonb", "text"],
    );
    assert.equal(syncedUpdate.changed, true);
    assert.equal(syncedUpdate.post.general.manager_phone, "0944555666");
    const { rows: [briefRow] } = await setup.query(
      "select manager_phone from public.recruitment_project_briefs where brief_id = $1::uuid",
      [created.post.brief_id],
    );
    assert.equal(briefRow.manager_phone, "0944555666");

    // 6. Verify internal helper has 0 grants
    const { rows: [aclRow] } = await setup.query(
      `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub_exec,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon_exec,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth_exec,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc_exec
         from pg_catalog.pg_proc p
        where p.oid = 'public.recruitment_post__internal_actor_phone(uuid)'::pg_catalog.regprocedure`,
    );
    assert.deepEqual(aclRow, { pub_exec: false, anon_exec: false, auth_exec: false, svc_exec: false });

    // 7. Migration #362: contact phone resolution & opt-in public portal contact_*
    const FORBIDDEN_PUBLIC_KEYS = [
      "manager_phone", "manager_name", "created_by_display_name", "updated_by_display_name",
      "withdrawn_by_display_name", "created_by_app_user_id", "updated_by_app_user_id",
      "withdrawn_by_app_user_id", "allowed_actions", "status", "project", "project_id",
      "industrial_park_id", "province_id", "withdrawn_at", "published_by",
    ];
    const assertNoForbiddenKeys = (obj) => {
      const stack = [obj];
      while (stack.length > 0) {
        const cur = stack.pop();
        if (!cur || typeof cur !== "object") continue;
        if (Array.isArray(cur)) { stack.push(...cur); continue; }
        for (const [k, v] of Object.entries(cur)) {
          assert.equal(FORBIDDEN_PUBLIC_KEYS.includes(k), false, `Forbidden public key leaked: ${k}`);
          if (v && typeof v === "object") stack.push(v);
        }
      }
    };

    const pubListDefault = await serviceRpc(
      "recruitment_post_public_portal_list_v1",
      [JSON.stringify({ page: 1, page_size: 20 })],
      ["jsonb"],
    );
    const defaultItem = pubListDefault.items.find((it) => it.brief_id === created.post.brief_id);
    assert.ok(defaultItem, "Published brief must appear in public list");
    assert.equal(Object.hasOwn(defaultItem, "contact_phone"), false);
    assert.equal(Object.hasOwn(defaultItem, "contact_name"), false);
    assert.equal(Object.hasOwn(defaultItem, "contact_role"), false);
    assertNoForbiddenKeys(pubListDefault);

    const pubGetV1 = await serviceRpc("recruitment_post_public_portal_get_v1", [defaultItem.public_slug], ["text"]);
    assert.equal(Object.hasOwn(pubGetV1.item, "contact_phone"), false);

    // Priority 1: active poster phone
    const pubListContact = await serviceRpc(
      "recruitment_post_public_portal_list_v1",
      [JSON.stringify({ page: 1, page_size: 20, include_contact: "true" })],
      ["jsonb"],
    );
    const contactItem = pubListContact.items.find((it) => it.brief_id === created.post.brief_id);
    assert.equal(contactItem.contact_phone, "0944555666");
    assert.equal(contactItem.contact_name, "Hồ sơ Nhân sự PM");
    assert.equal(contactItem.contact_role, "POSTER");
    assertNoForbiddenKeys(pubListContact);

    const pubGetV2 = await serviceRpc(
      "recruitment_post_public_portal_get_v2",
      [defaultItem.public_slug, true],
      ["text", "boolean"],
    );
    assert.equal(pubGetV2.item.contact_phone, "0944555666");
    assert.equal(pubGetV2.item.contact_role, "POSTER");
    assertNoForbiddenKeys(pubGetV2);

    // Priority 2: active poster with no phone -> active QLDA phone (internal projection + public portal)
    const unlinkedPost = await serviceRpc(
      "recruitment_post_create",
      [pmUnlinked.auth, pmUnlinked.app, JSON.stringify({
        project_id: "PRJ_RP_PHONE",
        industrial_park_id: parkId,
        ...makeContent({ customer_name: "KH Poster No Phone", manager_name: "Stored Name", manager_phone: "0933111222" }),
      }), nextUuid()],
      ["uuid", "uuid", "jsonb", "text"],
    );
    assert.equal(unlinkedPost.post.general.manager_phone, "0944555666");
    assert.equal(unlinkedPost.post.general.manager_name, "Hồ sơ Nhân sự PM");

    // Link person for pmUnlinked as second QLDA with phone 0977888999, then deactivate pmLinked
    const qlda2Person = await createPerson({
      code: "EMP-RP-QLDA2",
      fullName: "QLDA Hai",
      deptId: deptByKey.RECRUITMENT,
      accountRef: pmUnlinked.app,
      expectedAccountVersion: 1,
    });
    const qlda2PersonId = qlda2Person.person.person_id;
    await serviceRpc(
      "hrp_profile_update_fields_admin",
      [pmUnlinked.auth, pmUnlinked.app, qlda2PersonId, 1, "0977888999", null, null, null, "", "rp-qlda2-phone-1"],
      ["uuid", "uuid", "uuid", "integer", "text", "text", "text", "text", "text", "text"],
    );
    await setup.query(
      `update public.organization_persons
          set status = 'INACTIVE', deactivated_at = now(), deactivated_by_user_id = $2::uuid, deactivate_reason = 'test resigned'
        where person_id = $1::uuid`,
      [pmPersonId, OWNER.app],
    );
    const afterResignV2 = await serviceRpc(
      "recruitment_post_public_portal_get_v2",
      [defaultItem.public_slug, true],
      ["text", "boolean"],
    );
    assert.equal(afterResignV2.item.contact_phone, "0977888999");
    assert.equal(afterResignV2.item.contact_name, "QLDA Hai");
    assert.equal(afterResignV2.item.contact_role, "PROJECT_MANAGER");

    // Priority 3: clear qlda2 phone -> inactive poster MUST fail closed to hotline (even if manager_phone differs, link ended, or phone cleared)
    await setup.query("update public.organization_persons set phone = null where person_id = $1::uuid", [qlda2PersonId]);
    await setup.query("begin");
    await setup.query("select pg_catalog.set_config('recruitment_post.write_marker', 'on', true)");
    await setup.query(
      "update public.recruitment_project_briefs set manager_phone = '0933111222', manager_name = 'Resigned Old Name', version = version + 1, updated_at = clock_timestamp() where brief_id = $1::uuid",
      [created.post.brief_id],
    );
    await setup.query("commit");
    await setup.query(
      "update public.organization_account_person_links set ended_at = now(), version = version + 1 where app_user_id = $1::uuid and ended_at is null",
      [pmLinked.app],
    );
    await setup.query("update public.organization_persons set phone = null where person_id = $1::uuid", [pmPersonId]);
    await setup.query("update public.direct_entry_app_users set enabled = false where app_user_id = $1::uuid", [pmLinked.app]);

    const hotlineV2 = await serviceRpc(
      "recruitment_post_public_portal_get_v2",
      [defaultItem.public_slug, true],
      ["text", "boolean"],
    );
    assert.equal(hotlineV2.item.contact_phone, "0366 060 116");
    assert.equal(hotlineV2.item.contact_name, "Hotline HRPartner");
    assert.equal(hotlineV2.item.contact_role, "CONTACT");

    // Internal projection also replaces manager_name with Hotline HRPartner so resigned name is never paired with hotline
    const hotlineInternal = await serviceRpc(
      "recruitment_post_get",
      [pmUnlinked.auth, pmUnlinked.app, created.post.brief_id],
      ["uuid", "uuid", "uuid"],
    );
    assert.equal(hotlineInternal.post.general.manager_phone, "0366 060 116");
    assert.equal(hotlineInternal.post.general.manager_name, "Hotline HRPartner");

    // Disabled QLDA (ended verified link, stale a.is_current=true) and inactive recruiter MUST be skipped
    const qlda3User = await seedInternalAccount("pm.phone.qlda3.disabled", "QLDA Ba Disabled");
    const qlda4User = await seedInternalAccount("pm.phone.qlda4.inactiverec", "QLDA Bon InactiveRec");
    const qlda5User = await seedInternalAccount("pm.phone.qlda5.active", "QLDA Nam Active");
    const qlda3RecId = nextUuid();
    const qlda4RecId = nextUuid();
    const qlda5RecId = nextUuid();
    await setup.query(
      `insert into public.recruiters (recruiter_id, display_name, active) values
        ($1::uuid, 'Rec QLDA3 DisabledLink', true),
        ($2::uuid, 'Rec QLDA4 Inactive', true),
        ($3::uuid, 'Rec QLDA5 ActiveOpR', true)`,
      [qlda3RecId, qlda4RecId, qlda5RecId],
    );
    await setup.query(
      `insert into public.recruiter_provider_memberships (recruiter_id, provider_type, valid_from, is_current) values
        ($1::uuid, 'hrp', '2025-01-01', true),
        ($2::uuid, 'hrp', '2025-01-01', true),
        ($3::uuid, 'hrp', '2025-01-01', true)`,
      [qlda3RecId, qlda4RecId, qlda5RecId],
    );
    await setup.query(
      `insert into public.organization_persons (person_id, employee_code, full_name, joined_on, status, version, recruiter_id, phone) values
        ($1::uuid, 'EMP-RP-QLDA3', 'QLDA Ba', '2025-01-01', 'ACTIVE', 1, $2::uuid, '0966555444'),
        ($3::uuid, 'EMP-RP-QLDA4', 'QLDA Bon', '2025-01-01', 'ACTIVE', 1, $4::uuid, '0955444333'),
        ($5::uuid, 'EMP-RP-QLDA5', 'QLDA Nam', '2025-01-01', 'ACTIVE', 1, $6::uuid, '0944333222')`,
      [nextUuid(), qlda3RecId, nextUuid(), qlda4RecId, nextUuid(), qlda5RecId],
    );
    await setup.query(
      `insert into public.direct_entry_app_user_recruiter_links (app_user_id, recruiter_id, verified, valid_from, is_current) values
        ($1::uuid, $2::uuid, true, '2025-01-01', true),
        ($3::uuid, $4::uuid, true, '2025-01-01', true),
        ($5::uuid, $6::uuid, true, '2025-01-01', true)`,
      [qlda3User.app, qlda3RecId, qlda4User.app, qlda4RecId, qlda5User.app, qlda5RecId],
    );
    await setup.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current) values
        ('PRJ_RP_PHONE', $1::uuid, '2025-01-01', true),
        ('PRJ_RP_PHONE', $2::uuid, '2025-01-01', true)`,
      [qlda3RecId, qlda4RecId],
    );
    // Disable qlda3User (ends verified link is_current=false while leaving assignment is_current=true)
    await setup.query("update public.direct_entry_app_users set enabled = false where app_user_id = $1::uuid", [qlda3User.app]);
    // Simulate deactivated qlda4RecId even with stale a.is_current=true to verify r.active=true defense-in-depth
    await setup.query("begin");
    await setup.query("set local session_replication_role = 'replica'");
    await setup.query("update public.recruiters set active = false where recruiter_id = $1::uuid", [qlda4RecId]);
    await setup.query("update public.direct_entry_project_manager_assignments set is_current = true where manager_recruiter_id in ($1::uuid, $2::uuid)", [qlda3RecId, qlda4RecId]);
    await setup.query("commit");
    const { rows: qlda34State } = await setup.query(
      `select a.manager_recruiter_id, a.is_current, r.active as rec_active, l.is_current as link_current
         from public.direct_entry_project_manager_assignments a
         join public.recruiters r on r.recruiter_id = a.manager_recruiter_id
         left join public.direct_entry_app_user_recruiter_links l on l.recruiter_id = a.manager_recruiter_id
        where a.manager_recruiter_id in ($1::uuid, $2::uuid)`,
      [qlda3RecId, qlda4RecId],
    );
    assert.equal(qlda34State.find((r) => r.manager_recruiter_id === qlda3RecId)?.is_current, true);
    assert.equal(qlda34State.find((r) => r.manager_recruiter_id === qlda3RecId)?.link_current, false);
    assert.equal(qlda34State.find((r) => r.manager_recruiter_id === qlda4RecId)?.is_current, true);
    assert.equal(qlda34State.find((r) => r.manager_recruiter_id === qlda4RecId)?.rec_active, false);

    const skipDisabledQlda = await serviceRpc(
      "recruitment_post_public_portal_get_v2",
      [defaultItem.public_slug, true],
      ["text", "boolean"],
    );
    assert.equal(skipDisabledQlda.item.contact_phone, "0366 060 116");
    assert.equal(skipDisabledQlda.item.contact_name, "Hotline HRPartner");

    // Active recruiter with enabled user and op_r phone (no account_person_link) is picked, then skipped once deactivated
    await setup.query(
      `insert into public.direct_entry_project_manager_assignments (project_id, manager_recruiter_id, valid_from, is_current)
       values ('PRJ_RP_PHONE', $1::uuid, '2025-01-01', true)`,
      [qlda5RecId],
    );
    const pickQlda5 = await serviceRpc(
      "recruitment_post_public_portal_get_v2",
      [defaultItem.public_slug, true],
      ["text", "boolean"],
    );
    assert.equal(pickQlda5.item.contact_phone, "0944333222");
    assert.equal(pickQlda5.item.contact_name, "QLDA Nam");
    assert.equal(pickQlda5.item.contact_role, "PROJECT_MANAGER");
    await setup.query("update public.recruiters set active = false where recruiter_id = $1::uuid", [qlda5RecId]);

    // Active poster without org phone falls through to stored manager_phone; >160-char manager_name truncates cleanly to 160
    const longManagerName = "N".repeat(200);
    await setup.query("begin");
    await setup.query("select pg_catalog.set_config('recruitment_post.write_marker', 'on', true)");
    await setup.query(
      "update public.recruitment_project_briefs set manager_name = $2, version = version + 1, updated_at = clock_timestamp() where brief_id = $1::uuid",
      [unlinkedPost.post.brief_id, longManagerName],
    );
    await setup.query("commit");
    const pubListAfter = await serviceRpc(
      "recruitment_post_public_portal_list_v1",
      [JSON.stringify({ page: 1, page_size: 20, include_contact: "true" })],
      ["jsonb"],
    );
    const unlinkedPublicItem = pubListAfter.items.find((it) => it.brief_id === unlinkedPost.post.brief_id);
    assert.ok(unlinkedPublicItem, "unlinkedPost must appear in public list");
    assert.equal(unlinkedPublicItem.contact_phone, "0933111222");
    assert.equal(unlinkedPublicItem.contact_role, "CONTACT");
    assert.equal(unlinkedPublicItem.contact_name.length, 160);
    assert.equal(unlinkedPublicItem.contact_name, "N".repeat(160));

    // Verify zero grants on new internal helpers and service_role-only on get_v2
    for (const sig of [
      "public.recruitment_post__internal_resolve_contact(public.recruitment_project_briefs)",
      "public.recruitment_post__internal_portal_item(uuid, boolean)",
    ]) {
      const { rows: [r] } = await setup.query(
        `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub,
                pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
                pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc
           from pg_catalog.pg_proc p where p.oid = $1::pg_catalog.regprocedure`,
        [sig],
      );
      assert.deepEqual(r, { pub: false, anon: false, auth: false, svc: false }, sig);
    }
    const { rows: [v2Acl] } = await setup.query(
      `select pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') as pub,
              pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
              pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth,
              pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as svc
         from pg_catalog.pg_proc p where p.oid = 'public.recruitment_post_public_portal_get_v2(text, boolean)'::pg_catalog.regprocedure`,
    );
    assert.deepEqual(v2Acl, { pub: false, anon: false, auth: false, svc: true });
  });
});
