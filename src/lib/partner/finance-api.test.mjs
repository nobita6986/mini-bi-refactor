/**
 * Partner Vendor Finance Portal — Contract, API, Auth, Security & Fail-Closed Projection Suite.
 *
 * Pure ESM (`node --conditions=react-server --experimental-strip-types --test src/lib/partner/finance-api.test.mjs`).
 */
import assert from "node:assert/strict";
import test from "node:test";

import { PARTNER_DISALLOWED_AUTHORITY_HEADERS } from "./contract.ts";
import {
  handleGetPartnerFinanceMonthlyReport,
  handleGetPartnerFinanceOverview,
  handleGetPartnerFinanceTransactions,
} from "./finance-api.ts";
import {
  getCurrentHcmYearMonth,
  parsePartnerFinanceMonthlyQuery,
  parsePartnerFinanceOverviewQuery,
  parsePartnerFinanceTransactionsQuery,
  projectPartnerFinanceMonthlyReport,
  projectPartnerFinanceOverview,
  projectPartnerFinanceTransactions,
} from "./finance-contract.ts";
import {
  filterAndSortPartnerSubLedgers,
  summarizePartnerSubLedgers,
} from "./finance-overview-ui.ts";
import {
  classifyPartnerFinanceRpcError,
  createPartnerFinanceRepository,
} from "./finance-repository.ts";

const UUID_VENDOR_AUTH = "33333333-3333-4333-8333-333333333333";
const UUID_VENDOR_APP = "44444444-4444-4444-8444-444444444444";
const UUID_VENDOR_PA = "55555555-5555-4555-8555-555555555555";
const UUID_CTV_AUTH = "66666666-6666-4666-8666-666666666666";
const UUID_CTV_APP = "77777777-7777-4777-8777-777777777777";
const UUID_CTV_PA = "88888888-8888-4888-8888-888888888888";
const UUID_STAFF_AUTH = "99999999-9999-4999-8999-999999999999";
const UUID_STAFF_APP = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UUID_TXN_1 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function getReq(path, headers = {}) {
  return new Request(`https://app.example${path}`, {
    method: "GET",
    headers: {
      Origin: "https://app.example",
      Host: "app.example",
      ...headers,
    },
  });
}

function makeVendorActor({
  mustChangePassword = false,
  enabled = true,
  auth_subject = UUID_VENDOR_AUTH,
  app_user_id = UUID_VENDOR_APP,
} = {}) {
  return {
    auth_subject,
    app_user_id,
    display_name: "Vendor One",
    enabled,
    capabilities: [],
    scopes: [{ kind: "own", reference: app_user_id, valid_from: "0001-01-01", valid_to: null }],
    self_recruiter_suggestion: null,
    partner_account: {
      partner_account_id: UUID_VENDOR_PA,
      partner_kind: "VENDOR",
      vendor_id: "VND_A",
      collaborator_id: null,
      partner_id: "VND_A",
      partner_display_name: "Vendor One",
      partner_active: true,
      canonical_code: "vnd_a",
      username: "vnd_a",
      account_state: mustChangePassword ? "ACTIVE_MUST_CHANGE_PASSWORD" : "ACTIVE",
      activated_at: "2026-11-01T00:00:00Z",
      must_change_password: mustChangePassword,
      password_changed_at: mustChangePassword ? null : "2026-11-01T01:00:00Z",
    },
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
}

function makeCtvActor() {
  return {
    auth_subject: UUID_CTV_AUTH,
    app_user_id: UUID_CTV_APP,
    display_name: "CTV One",
    enabled: true,
    capabilities: [],
    scopes: [{ kind: "own", reference: UUID_CTV_APP, valid_from: "0001-01-01", valid_to: null }],
    self_recruiter_suggestion: null,
    partner_account: {
      partner_account_id: UUID_CTV_PA,
      partner_kind: "COLLABORATOR",
      vendor_id: null,
      collaborator_id: "ctv_1",
      partner_id: "ctv_1",
      partner_display_name: "CTV One",
      partner_active: true,
      canonical_code: "ctv_1",
      username: "ctv_1",
      account_state: "ACTIVE",
      activated_at: "2026-11-01T00:00:00Z",
      must_change_password: false,
      password_changed_at: "2026-11-01T01:00:00Z",
    },
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
}

function makeStaffActor() {
  return {
    auth_subject: UUID_STAFF_AUTH,
    app_user_id: UUID_STAFF_APP,
    display_name: "Internal Accountant",
    enabled: true,
    capabilities: ["entry_admin"],
    scopes: [{ kind: "all", reference: "all", valid_from: "2025-01-01", valid_to: null }],
    self_recruiter_suggestion: null,
    session: { provider: "supabase", verification: "getUser", authenticated_at: null },
  };
}

function makeValidOverview(overrides = {}) {
  return {
    authorization_date: "2026-11-30",
    vendor: { vendor_id: "VND_A", display_name: "Vendor One" },
    filters: { project_id: null, contract_type: "all" },
    summary: {
      payable_minor: "9007199254741000",
      sub_ledger_advance_minor: "3000000",
      shared_advance_balance_minor: "6000000",
      shared_advance_movement_count: 2,
      sub_ledger_count: 1,
      has_any_ledger: true,
    },
    sub_ledgers: [
      {
        book_key: "0123456789abcdef0123456789abcdef",
        ledger_scope: "PROJECT_ACCOUNTANT",
        project_id: "prj_1",
        project_display_name: "Project One",
        project_active: true,
        contract_type: "SEASONAL",
        current_balance_minor: "9007199254741000",
        balance_direction: "PAYABLE",
        payable_minor: "9007199254741000",
        advance_minor: "0",
        entry_count: 2,
        has_opening_entry: false,
        latest_effective_date: "2026-11-25",
      },
    ],
    available_projects: [{ project_id: "prj_1", display_name: "Project One", active: true }],
    ...overrides,
  };
}

function makeValidTransactions(overrides = {}) {
  return {
    filters: {
      project_id: null,
      contract_type: "all",
      month: "2026-11",
      category: "all",
    },
    pagination: {
      page: 1,
      page_size: 25,
      total_count: 1,
      total_pages: 1,
    },
    items: [
      {
        transaction_id: UUID_TXN_1,
        source_kind: "SUB_LEDGER",
        ledger_scope: "PROJECT_ACCOUNTANT",
        effective_date: "2026-11-25",
        document_no: "PC-20261125-0001",
        project_id: "prj_1",
        project_display_name: "Project One",
        contract_type: "SEASONAL",
        transaction_type: "DEBT_RECORDED",
        transaction_category: "OBLIGATION",
        amount_minor: "9007199254740995",
        balance_delta_minor: "9007199254740995",
        balance_after_minor: "9007199254740995",
        is_reversed: false,
        reversed_document_no: null,
        created_at: "2026-11-25T10:00:00.000000Z",
      },
    ],
    ...overrides,
  };
}

function makeValidMonthlyReport(overrides = {}) {
  return {
    authorization_date: "2026-11-30",
    vendor: { vendor_id: "VND_A", display_name: "Vendor One" },
    filters: { month: "2026-11", project_id: null, contract_type: "all" },
    totals: {
      sub_ledger_count: 1,
      balance_before_month_payable_minor: "0",
      balance_before_month_advance_minor: "0",
      opening_payable_in_month_minor: "0",
      opening_advance_in_month_minor: "0",
      opening_payable_minor: "0",
      opening_advance_minor: "0",
      obligations_in_month_minor: "9007199254741000",
      paid_in_month_minor: "0",
      advanced_in_month_minor: "0",
      advance_offset_in_month_minor: "0",
      paid_and_advanced_in_month_minor: "0",
      closing_payable_minor: "9007199254741000",
      closing_advance_minor: "0",
    },
    rows: [
      {
        book_key: "0123456789abcdef0123456789abcdef",
        project_id: "prj_1",
        project_display_name: "Project One",
        project_active: true,
        contract_type: "SEASONAL",
        balance_before_month_minor: "0",
        opening_payable_in_month_minor: "0",
        opening_advance_in_month_minor: "0",
        opening_payable_minor: "0",
        opening_advance_minor: "0",
        obligations_in_month_minor: "9007199254741000",
        paid_in_month_minor: "0",
        advanced_in_month_minor: "0",
        advance_offset_in_month_minor: "0",
        paid_and_advanced_in_month_minor: "0",
        net_change_in_month_minor: "9007199254741000",
        closing_balance_minor: "9007199254741000",
        closing_direction: "PAYABLE",
        closing_payable_minor: "9007199254741000",
        closing_advance_minor: "0",
        current_balance_minor: "9007199254741000",
        in_month_entry_count: 2,
        total_entry_count: 2,
      },
    ],
    legacy_rows: [],
    ...overrides,
  };
}

function makeDeps({ actor = makeVendorActor(), sessionResult = null, repoOverrides = {} } = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      resolveSession: async () =>
        sessionResult ?? {
          actor: { ok: true, actor },
          response_headers: {},
        },
      repository: {
        getOverview: async (input) => {
          calls.push(["getOverview", input]);
          return { ok: true, data: makeValidOverview() };
        },
        listTransactions: async (input) => {
          calls.push(["listTransactions", input]);
          return { ok: true, data: makeValidTransactions() };
        },
        getMonthlyReport: async (input) => {
          calls.push(["getMonthlyReport", input]);
          return { ok: true, data: makeValidMonthlyReport() };
        },
        ...repoOverrides,
      },
    },
  };
}

test("1. Forbidden authority query keys and disallowed headers return 400 CLIENT_AUTHORITY_FIELD_FORBIDDEN", async () => {
  const forbiddenQueryParams = [
    "vendor_id=VND_B",
    "vendorId=VND_B",
    "vendor-id=VND_B",
    "collaborator_id=CTV_1",
    "partner_id=VND_B",
    "partnerId=VND_B",
    "partner_account_id=123",
    "partner_kind=VENDOR",
    "accountant_ref=123",
    "accountant_user_id=123",
    "responsible_accountant_user_id=123",
    "app_user_id=123",
    "auth_subject=123",
    "actor_id=123",
    "user_id=123",
  ];

  const endpoints = [
    ["/api/partner/finance", handleGetPartnerFinanceOverview],
    ["/api/partner/finance/transactions", handleGetPartnerFinanceTransactions],
    ["/api/partner/finance/monthly", handleGetPartnerFinanceMonthlyReport],
  ];

  for (const [basePath, handler] of endpoints) {
    for (const q of forbiddenQueryParams) {
      let called = false;
      const res = await handler(getReq(`${basePath}?${q}`), "true", {
        resolveSession: async () => {
          called = true;
          throw new Error("should not reach session");
        },
        repository: makeDeps().deps.repository,
      });
      assert.equal(res.status, 400, `${basePath}?${q} must return 400`);
      assert.deepEqual(await res.json(), { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" });
      assert.equal(called, false);
    }

    for (const headerName of PARTNER_DISALLOWED_AUTHORITY_HEADERS) {
      let called = false;
      const res = await handler(getReq(basePath, { [headerName]: "spoof" }), "true", {
        resolveSession: async () => {
          called = true;
          throw new Error("should not reach session");
        },
        repository: makeDeps().deps.repository,
      });
      assert.equal(res.status, 400, `${basePath} with header ${headerName} must return 400`);
      assert.deepEqual(await res.json(), { ok: false, code: "CLIENT_AUTHORITY_FIELD_FORBIDDEN" });
      assert.equal(called, false);
    }
  }
});

test("2. Feature gate, auth lifecycle, role isolation, and initial-password Vendor access", async () => {
  const endpoints = [
    ["/api/partner/finance", handleGetPartnerFinanceOverview, "overview"],
    ["/api/partner/finance/transactions", handleGetPartnerFinanceTransactions, "transactions"],
    ["/api/partner/finance/monthly?month=2026-11", handleGetPartnerFinanceMonthlyReport, "report"],
  ];

  for (const [urlPath, handler, payloadKey] of endpoints) {
    // Feature flag disabled -> 404 without calling session
    let sessionCalled = false;
    for (const flag of [undefined, "false", ""]) {
      const gated = await handler(getReq(urlPath), flag, {
        resolveSession: async () => {
          sessionCalled = true;
          throw new Error("must not resolve session when gated");
        },
        repository: makeDeps().deps.repository,
      });
      assert.equal(gated.status, 404);
      assert.deepEqual(await gated.json(), { ok: false, code: "NOT_FOUND" });
      assert.equal(sessionCalled, false);
    }

    // Session resolver throws -> 503 PARTNER_UNAVAILABLE
    const sessErr = await handler(getReq(urlPath), "true", {
      resolveSession: async () => {
        throw new Error("boom");
      },
      repository: makeDeps().deps.repository,
    });
    assert.equal(sessErr.status, 503);
    assert.deepEqual(await sessErr.json(), { ok: false, code: "PARTNER_UNAVAILABLE" });

    // Unauthenticated -> 401 UNAUTHENTICATED
    const unauth = await handler(
      getReq(urlPath),
      "true",
      makeDeps({ sessionResult: { actor: { ok: false, reason: "UNAUTHENTICATED" }, response_headers: {} } }).deps,
    );
    assert.equal(unauth.status, 401);
    assert.deepEqual(await unauth.json(), { ok: false, code: "UNAUTHENTICATED" });

    // Pending activation -> 403 ACCOUNT_PENDING_ACTIVATION
    const pending = await handler(
      getReq(urlPath),
      "true",
      makeDeps({
        sessionResult: { actor: { ok: false, reason: "ACTOR_PENDING_ACTIVATION" }, response_headers: {} },
      }).deps,
    );
    assert.equal(pending.status, 403);
    assert.deepEqual(await pending.json(), { ok: false, code: "ACCOUNT_PENDING_ACTIVATION" });

    // Disabled / revoked / non-UUID actor -> 403 ACTOR_NOT_AVAILABLE
    for (const badDeps of [
      makeDeps({ sessionResult: { actor: { ok: false, reason: "ACTOR_DISABLED" }, response_headers: {} } }).deps,
      makeDeps({ actor: makeVendorActor({ enabled: false }) }).deps,
      makeDeps({ actor: makeVendorActor({ auth_subject: "not-a-uuid" }) }).deps,
      makeDeps({ actor: makeVendorActor({ app_user_id: "not-a-uuid" }) }).deps,
    ]) {
      const avail = await handler(getReq(urlPath), "true", badDeps);
      assert.equal(avail.status, 403);
      assert.deepEqual(await avail.json(), { ok: false, code: "ACTOR_NOT_AVAILABLE" });
    }

    // CTV partner gets 200 OK on /api/partner/finance/**; internal staff stays 403 PARTNER_FORBIDDEN
    const ctvDeps = makeDeps({ actor: makeCtvActor() });
    const ctvOk = await handler(getReq(urlPath), "true", ctvDeps.deps);
    assert.equal(ctvOk.status, 200);
    const staffForbidden = await handler(getReq(urlPath), "true", makeDeps({ actor: makeStaffActor() }).deps);
    assert.equal(staffForbidden.status, 403);
    assert.deepEqual(await staffForbidden.json(), { ok: false, code: "PARTNER_FORBIDDEN" });

    // ACTIVE_MUST_CHANGE_PASSWORD Vendor -> 200 OK
    const { deps, calls } = makeDeps({ actor: makeVendorActor({ mustChangePassword: true }) });
    const okRes = await handler(getReq(urlPath), "true", deps);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.headers.get("Cache-Control"), "private, no-store");
    const body = await okRes.json();
    assert.equal(body.ok, true);
    assert.ok(body[payloadKey]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].auth_subject, UUID_VENDOR_AUTH);
    assert.equal(calls[0][1].app_user_id, UUID_VENDOR_APP);
  }
});

test("3. Query parsers & handlers reject unknown, duplicate, and invalid parameters (400 PARTNER_INVALID)", async () => {
  const { deps } = makeDeps();

  // Overview query validation
  const emptyPeriod = { period_mode: null, period_id: null, month: null, from_date: null, to_date: null };
  assert.deepEqual(parsePartnerFinanceOverviewQuery(new URL("https://app.example/api/partner/finance")), {
    ok: true,
    value: { project_id: null, contract_type: "all", ...emptyPeriod },
  });
  assert.deepEqual(
    parsePartnerFinanceOverviewQuery(new URL("https://app.example/api/partner/finance?project_id=prj_1&contract_type=OFFICIAL")),
    { ok: true, value: { project_id: "prj_1", contract_type: "OFFICIAL", ...emptyPeriod } },
  );
  assert.deepEqual(
    parsePartnerFinanceOverviewQuery(new URL("https://app.example/api/partner/finance?period_mode=current")),
    { ok: true, value: { project_id: null, contract_type: "all", ...emptyPeriod, period_mode: "current" } },
  );
  assert.deepEqual(
    parsePartnerFinanceOverviewQuery(new URL(`https://app.example/api/partner/finance?period_id=${UUID_TXN_1}`)),
    { ok: true, value: { project_id: null, contract_type: "all", ...emptyPeriod, period_id: UUID_TXN_1 } },
  );
  assert.deepEqual(
    parsePartnerFinanceOverviewQuery(new URL(`https://app.example/api/partner/finance?period_mode=period&period_id=${UUID_TXN_1}`)),
    { ok: true, value: { project_id: null, contract_type: "all", ...emptyPeriod, period_mode: "period", period_id: UUID_TXN_1 } },
  );
  assert.deepEqual(
    parsePartnerFinanceOverviewQuery(new URL("https://app.example/api/partner/finance?period_mode=month&month=2026-11")),
    { ok: true, value: { project_id: null, contract_type: "all", ...emptyPeriod, period_mode: "month", month: "2026-11" } },
  );
  assert.deepEqual(
    parsePartnerFinanceOverviewQuery(new URL("https://app.example/api/partner/finance?period_mode=custom&from_date=2026-11-01&to_date=2026-11-15")),
    { ok: true, value: { project_id: null, contract_type: "all", ...emptyPeriod, period_mode: "custom", from_date: "2026-11-01", to_date: "2026-11-15" } },
  );
  for (const badOverview of [
    "https://app.example/api/partner/finance?unknown=1",
    "https://app.example/api/partner/finance?project_id=a&project_id=b",
    "https://app.example/api/partner/finance?project_id=../etc",
    "https://app.example/api/partner/finance?contract_type=TEMP",
    "https://app.example/api/partner/finance?period_mode=bogus",
    "https://app.example/api/partner/finance?period_mode=all&month=2026-11",
    "https://app.example/api/partner/finance?period_mode=current&month=2026-11",
    `https://app.example/api/partner/finance?period_mode=current&period_id=${UUID_TXN_1}`,
    "https://app.example/api/partner/finance?period_mode=period",
    "https://app.example/api/partner/finance?period_mode=month",
    "https://app.example/api/partner/finance?period_mode=custom&from_date=2026-11-01",
    "https://app.example/api/partner/finance?period_mode=custom&from_date=2026-11-15&to_date=2026-11-01",
    `https://app.example/api/partner/finance?period_id=${UUID_TXN_1}&month=2026-11`,
  ]) {
    assert.deepEqual(parsePartnerFinanceOverviewQuery(new URL(badOverview)), {
      ok: false,
      code: "PARTNER_INVALID",
      status: 400,
    });
    const res = await handleGetPartnerFinanceOverview(new Request(badOverview), "true", deps);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { ok: false, code: "PARTNER_INVALID" });
  }

  // Transactions query validation
  assert.deepEqual(
    parsePartnerFinanceTransactionsQuery(
      new URL("https://app.example/api/partner/finance/transactions?month=2026-11&category=OFFSET&due_status=overdue&page=2&page_size=50"),
    ),
    {
      ok: true,
      value: {
        project_id: null,
        contract_type: "all",
        month: "2026-11",
        period_id: null,
        from_date: null,
        to_date: null,
        category: "OFFSET",
        due_status: "OVERDUE",
        page: 2,
        page_size: 50,
      },
    },
  );
  assert.equal(
    parsePartnerFinanceTransactionsQuery(
      new URL(`https://app.example/api/partner/finance/transactions?period_id=${UUID_TXN_1}`),
    ).ok,
    true,
  );
  assert.equal(
    parsePartnerFinanceTransactionsQuery(
      new URL("https://app.example/api/partner/finance/transactions?from_date=2026-11-01&to_date=2026-11-30"),
    ).ok,
    true,
  );
  for (const badTxn of [
    "https://app.example/api/partner/finance/transactions?extra=1",
    "https://app.example/api/partner/finance/transactions?page=1&page=2",
    "https://app.example/api/partner/finance/transactions?month=2026-13",
    "https://app.example/api/partner/finance/transactions?month=1969-12",
    "https://app.example/api/partner/finance/transactions?month=3000-01",
    "https://app.example/api/partner/finance/transactions?category=UNKNOWN",
    "https://app.example/api/partner/finance/transactions?due_status=LATE",
    `https://app.example/api/partner/finance/transactions?period_id=${UUID_TXN_1}&month=2026-11`,
    "https://app.example/api/partner/finance/transactions?from_date=2026-11-10&to_date=2026-11-01",
    "https://app.example/api/partner/finance/transactions?from_date=2026-11-01",
    "https://app.example/api/partner/finance/transactions?page=0",
    "https://app.example/api/partner/finance/transactions?page=1001",
    "https://app.example/api/partner/finance/transactions?page_size=0",
    "https://app.example/api/partner/finance/transactions?page_size=101",
    "https://app.example/api/partner/finance/transactions?page_size=1.5",
  ]) {
    assert.deepEqual(parsePartnerFinanceTransactionsQuery(new URL(badTxn)), {
      ok: false,
      code: "PARTNER_INVALID",
      status: 400,
    });
    const res = await handleGetPartnerFinanceTransactions(new Request(badTxn), "true", deps);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { ok: false, code: "PARTNER_INVALID" });
  }

  // Monthly report query validation + HCM timezone default month
  assert.equal(getCurrentHcmYearMonth(new Date("2026-11-30T17:30:00Z")), "2026-12");
  assert.deepEqual(
    parsePartnerFinanceMonthlyQuery(
      new URL("https://app.example/api/partner/finance/monthly"),
      new Date("2026-11-30T17:30:00Z"),
    ),
    {
      ok: true,
      value: {
        month: "2026-12",
        period_id: null,
        from_date: null,
        to_date: null,
        project_id: null,
        contract_type: "all",
      },
    },
  );
  assert.deepEqual(
    parsePartnerFinanceMonthlyQuery(
      new URL(`https://app.example/api/partner/finance/monthly?period_id=${UUID_TXN_1}`),
      new Date("2026-11-30T17:30:00Z"),
    ),
    {
      ok: true,
      value: {
        month: null,
        period_id: UUID_TXN_1,
        from_date: null,
        to_date: null,
        project_id: null,
        contract_type: "all",
      },
    },
  );
  for (const badMonthly of [
    "https://app.example/api/partner/finance/monthly?foo=1",
    "https://app.example/api/partner/finance/monthly?month=2026-02&month=2026-03",
    "https://app.example/api/partner/finance/monthly?month=2026-00",
    "https://app.example/api/partner/finance/monthly?contract_type=BOGUS",
  ]) {
    assert.deepEqual(parsePartnerFinanceMonthlyQuery(new URL(badMonthly)), {
      ok: false,
      code: "PARTNER_INVALID",
      status: 400,
    });
    const res = await handleGetPartnerFinanceMonthlyReport(new Request(badMonthly), "true", deps);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { ok: false, code: "PARTNER_INVALID" });
  }
});

test("4. Fail-closed output projections reject PII keys, invalid money strings, schema drift, and preserve BigInt precision", async () => {
  // Valid payloads with > Number.MAX_SAFE_INTEGER strings pass verbatim
  const validOverview = projectPartnerFinanceOverview(makeValidOverview());
  assert.equal(validOverview?.summary.payable_minor, "9007199254741000");

  const validTxns = projectPartnerFinanceTransactions(makeValidTransactions());
  assert.equal(validTxns?.items[0].amount_minor, "9007199254740995");

  const validMonthly = projectPartnerFinanceMonthlyReport(makeValidMonthlyReport());
  assert.equal(validMonthly?.totals.closing_payable_minor, "9007199254741000");

  // Finance v2 additive payloads (CTV partner, periods, overdue, tax_type) pass while preserving mobile vendor/filters keys
  const v2Overview = projectPartnerFinanceOverview(
    makeValidOverview({
      partner: { partner_kind: "COLLABORATOR", partner_id: "CTV_1", display_name: "CTV One", tax_type: "TNCN" },
      summary: { ...makeValidOverview().summary, overdue_payable_minor: "500000", overdue_entry_count: 1 },
      sub_ledgers: [{ ...makeValidOverview().sub_ledgers[0], overdue_payable_minor: "500000", overdue_entry_count: 1 }],
      periods: [{ period_id: UUID_TXN_1, period_code: "2026-11", label: "Tháng 11/2026", start_date: "2026-11-01", end_date: "2026-11-30", status: "OPEN" }],
    }),
  );
  assert.equal(v2Overview?.partner?.partner_kind, "COLLABORATOR");
  assert.equal(v2Overview?.partner?.tax_type, "TNCN");
  assert.equal(v2Overview?.periods?.[0].period_code, "2026-11");

  // Period metrics additive overview payload passes while rejecting invalid period_window / signed money
  const periodOverview = projectPartnerFinanceOverview(
    makeValidOverview({
      period_window: {
        mode: "period",
        period_id: UUID_TXN_1,
        period_code: "2026-11",
        label: "Kỳ 11/2026",
        start_date: "2026-11-01",
        end_date: "2026-11-30",
        status: "OPEN",
        month: null,
      },
      summary: {
        ...makeValidOverview().summary,
        total_opening_balance_minor: "-100000",
        total_period_payable_minor: "500000",
        total_period_paid_minor: "200000",
      },
      sub_ledgers: [
        {
          ...makeValidOverview().sub_ledgers[0],
          opening_balance_minor: "-100000",
          period_payable_minor: "500000",
          period_paid_minor: "200000",
          period_payment_minor: "150000",
          period_advance_offset_minor: "50000",
          period_entry_count: 3,
        },
      ],
    }),
  );
  assert.equal(periodOverview?.period_window?.label, "Kỳ 11/2026");
  assert.equal(periodOverview?.summary.total_opening_balance_minor, "-100000");
  assert.equal(periodOverview?.sub_ledgers[0].period_entry_count, 3);
  assert.equal(
    projectPartnerFinanceOverview(
      makeValidOverview({ period_window: { mode: "current", period_id: null, period_code: null, label: null, start_date: null, end_date: null, status: null, month: null } }),
    ),
    null,
  );

  const v2Txns = projectPartnerFinanceTransactions(
    makeValidTransactions({
      filters: { ...makeValidTransactions().filters, period_id: UUID_TXN_1, from_date: "2026-11-01", to_date: "2026-11-30", due_status: "OVERDUE" },
      items: [{
        ...makeValidTransactions().items[0],
        due_date: "2026-11-20",
        reference_document_no: "HD-001",
        tax_type: "VAT",
        remaining_payable_minor: "9007199254740995",
        due_status: "OVERDUE",
        overdue_days: 5,
      }],
    }),
  );
  assert.equal(v2Txns?.items[0].due_status, "OVERDUE");
  assert.equal(v2Txns?.items[0].tax_type, "VAT");

  const v2Monthly = projectPartnerFinanceMonthlyReport(
    makeValidMonthlyReport({
      partner: { partner_kind: "VENDOR", partner_id: "VND_A", display_name: "Vendor One", tax_type: "VAT" },
      period: { period_id: UUID_TXN_1, period_code: "2026-11", label: "Tháng 11/2026", start_date: "2026-11-01", end_date: "2026-11-30", status: "CLOSED", month: null },
      filters: { month: null, period_id: UUID_TXN_1, from_date: "2026-11-01", to_date: "2026-11-30", project_id: null, contract_type: "all" },
      totals: { ...makeValidMonthlyReport().totals, overdue_payable_minor: "100", overdue_entry_count: 1 },
      rows: [{ ...makeValidMonthlyReport().rows[0], overdue_payable_minor: "100", overdue_entry_count: 1 }],
    }),
  );
  assert.equal(v2Monthly?.period?.status, "CLOSED");
  assert.equal(v2Monthly?.totals.overdue_entry_count, 1);

  // Forbidden PII keys anywhere in payload -> rejected (null -> 503 PARTNER_UNAVAILABLE)
  for (const piiKey of [
    "accountant_ref",
    "accountant_user_id",
    "responsible_accountant_display_name",
    "created_by_user_id",
    "auth_subject",
    "app_user_id",
  ]) {
    const poisonedOverview = makeValidOverview();
    poisonedOverview.sub_ledgers[0][piiKey] = "leak";
    assert.equal(projectPartnerFinanceOverview(poisonedOverview), null);

    const poisonedTxns = makeValidTransactions();
    poisonedTxns.items[0][piiKey] = "leak";
    assert.equal(projectPartnerFinanceTransactions(poisonedTxns), null);

    const poisonedMonthly = makeValidMonthlyReport();
    poisonedMonthly.rows[0][piiKey] = "leak";
    assert.equal(projectPartnerFinanceMonthlyReport(poisonedMonthly), null);
  }

  // Invalid money strings & invalid combinations
  for (const badMoney of ["100.5", "0100", "+100", "1,000", 1000, "", null]) {
    const badOv = makeValidOverview();
    badOv.summary.payable_minor = badMoney;
    assert.equal(projectPartnerFinanceOverview(badOv), null);

    const badMon = makeValidMonthlyReport();
    badMon.totals.obligations_in_month_minor = badMoney;
    assert.equal(projectPartnerFinanceMonthlyReport(badMon), null);
  }

  const negNonNeg = makeValidOverview();
  negNonNeg.summary.payable_minor = "-5";
  assert.equal(projectPartnerFinanceOverview(negNonNeg), null);

  const badDate = makeValidOverview();
  badDate.authorization_date = "2026-02-30";
  assert.equal(projectPartnerFinanceOverview(badDate), null);

  const badTxnCombo = makeValidTransactions();
  badTxnCombo.items[0].transaction_type = "ADVANCE_FUNDED"; // invalid for SUB_LEDGER
  assert.equal(projectPartnerFinanceTransactions(badTxnCombo), null);

  const badSharedCombo = makeValidTransactions();
  badSharedCombo.items[0].source_kind = "SHARED_ADVANCE";
  badSharedCombo.items[0].ledger_scope = "SHARED_ADVANCE";
  badSharedCombo.items[0].transaction_type = "PAYMENT_RECORDED"; // invalid for SHARED_ADVANCE
  assert.equal(projectPartnerFinanceTransactions(badSharedCombo), null);

  // End-to-end repository -> API handler fail-closed 503 when RPC returns poisoned/malformed data
  const poisonedRepo = createPartnerFinanceRepository(async () => ({
    data: {
      ...makeValidOverview(),
      extra_field: "drift",
    },
    error: null,
  }));
  const res = await handleGetPartnerFinanceOverview(getReq("/api/partner/finance"), "true", {
    resolveSession: async () => ({ actor: { ok: true, actor: makeVendorActor() }, response_headers: {} }),
    repository: poisonedRepo,
  });
  assert.equal(res.status, 503);
  assert.deepEqual(await res.json(), { ok: false, code: "PARTNER_UNAVAILABLE" });
});

test("5. Repository error classification maps SQLSTATE and domain errors fail-closed", async () => {
  assert.equal(classifyPartnerFinanceRpcError({ code: "42501", message: "PARTNER_PORTAL_FORBIDDEN" }), "PARTNER_FORBIDDEN");
  assert.equal(classifyPartnerFinanceRpcError({ code: "42501", message: "VENDOR_FINANCE_ACCESS_DENIED" }), "PARTNER_FORBIDDEN");
  assert.equal(classifyPartnerFinanceRpcError({ code: "22023", message: "PARTNER_INVALID" }), "PARTNER_INVALID");
  assert.equal(classifyPartnerFinanceRpcError({ code: "P0002", message: "VENDOR_FINANCE_VENDOR_NOT_FOUND" }), "PARTNER_NOT_FOUND");
  assert.equal(classifyPartnerFinanceRpcError({ code: "22023", message: "VENDOR_FINANCE_AMOUNT_INVALID" }), "PARTNER_INVALID");

  const throwingRepo = createPartnerFinanceRepository(async () => {
    throw new Error("connection lost");
  });
  assert.deepEqual(
    await throwingRepo.getOverview({
      auth_subject: UUID_VENDOR_AUTH,
      app_user_id: UUID_VENDOR_APP,
      project_id: null,
      contract_type: "all",
    }),
    { ok: false, code: "PARTNER_UNAVAILABLE" },
  );
});

test("6. Partner portal as-of-date Dec payment & two-period cross-period reversal numeric parity with BI", async () => {
  const DEC_PERIOD_ID = "11111111-1111-4111-8111-111111111111";
  const JAN_PERIOD_ID = "22222222-2222-4222-8222-222222222222";
  const actor = makeVendorActor();

  const { deps } = makeDeps({
    actor,
    repoOverrides: {
      getOverview: async () => ({
        ok: true,
        data: makeValidOverview({
          summary: {
            payable_minor: "5000000",
            sub_ledger_advance_minor: "0",
            shared_advance_balance_minor: "2500000",
            shared_advance_movement_count: 1,
            sub_ledger_count: 1,
            has_any_ledger: true,
            overdue_payable_minor: "4500000",
            overdue_entry_count: 3,
          },
          sub_ledgers: [
            {
              ...makeValidOverview().sub_ledgers[0],
              contract_type: "OFFICIAL",
              current_balance_minor: "5000000",
              payable_minor: "5000000",
              overdue_payable_minor: "4500000",
              overdue_entry_count: 3,
            },
          ],
        }),
      }),
      listTransactions: async () => ({
        ok: true,
        data: makeValidTransactions({
          filters: {
            project_id: "prj_1",
            contract_type: "OFFICIAL",
            month: null,
            period_id: DEC_PERIOD_ID,
            from_date: "2026-12-01",
            to_date: "2026-12-31",
            category: "all",
            due_status: null,
          },
          items: [
            {
              ...makeValidTransactions().items[0],
              effective_date: "2026-12-15",
              document_no: "PC-20261215-0001",
              contract_type: "OFFICIAL",
              transaction_type: "PAYMENT_RECORDED",
              transaction_category: "PAYMENT",
              amount_minor: "1800000",
              balance_delta_minor: "-1800000",
              balance_after_minor: "3200000",
              is_reversed: false,
              reversed_document_no: null,
            },
          ],
        }),
      }),
      getMonthlyReport: async ({ period_id }) => {
        const isJan = period_id === JAN_PERIOD_ID;
        const openingPayable = isJan ? "3200000" : "0";
        const obligations = isJan ? "1800000" : "5000000";
        const paid = isJan ? "0" : "1800000";
        const closing = isJan ? "5000000" : "3200000";
        const overdue = isJan ? "4500000" : "1200000";
        const overdueCount = isJan ? 3 : 1;
        return {
          ok: true,
          data: makeValidMonthlyReport({
            period: {
              period_id: isJan ? JAN_PERIOD_ID : DEC_PERIOD_ID,
              period_code: isJan ? "2027-01" : "2026-12",
              label: isJan ? "Kỳ 01/2027" : "Kỳ 12/2026",
              start_date: isJan ? "2027-01-01" : "2026-12-01",
              end_date: isJan ? "2027-01-31" : "2026-12-31",
              status: "OPEN",
              month: isJan ? "2027-01" : "2026-12",
            },
            filters: {
              month: null,
              period_id: isJan ? JAN_PERIOD_ID : DEC_PERIOD_ID,
              from_date: isJan ? "2027-01-01" : "2026-12-01",
              to_date: isJan ? "2027-01-31" : "2026-12-31",
              project_id: null,
              contract_type: "all",
            },
            totals: {
              sub_ledger_count: 1,
              balance_before_month_payable_minor: openingPayable,
              balance_before_month_advance_minor: "0",
              opening_payable_in_month_minor: "0",
              opening_advance_in_month_minor: "0",
              opening_payable_minor: openingPayable,
              opening_advance_minor: "0",
              obligations_in_month_minor: obligations,
              paid_in_month_minor: paid,
              advanced_in_month_minor: "0",
              advance_offset_in_month_minor: "0",
              paid_and_advanced_in_month_minor: paid,
              closing_payable_minor: closing,
              closing_advance_minor: "0",
              overdue_payable_minor: overdue,
              overdue_entry_count: overdueCount,
            },
            rows: [
              {
                ...makeValidMonthlyReport().rows[0],
                contract_type: "OFFICIAL",
                balance_before_month_minor: openingPayable,
                opening_payable_minor: openingPayable,
                obligations_in_month_minor: obligations,
                paid_in_month_minor: paid,
                paid_and_advanced_in_month_minor: paid,
                net_change_in_month_minor: String(Number(obligations) - Number(paid)),
                closing_balance_minor: closing,
                closing_payable_minor: closing,
                current_balance_minor: closing,
                overdue_payable_minor: overdue,
                overdue_entry_count: overdueCount,
              },
            ],
          }),
        };
      },
    },
  });

  // Dec payment appears active (is_reversed: false) when querying Period 1 (Dec 2026)
  const decTxnsRes = await handleGetPartnerFinanceTransactions(
    getReq(`/api/partner/finance/transactions?period_id=${DEC_PERIOD_ID}&project_id=prj_1`),
    "true",
    deps,
  );
  assert.equal(decTxnsRes.status, 200);
  const decTxnsBody = await decTxnsRes.json();
  assert.equal(decTxnsBody.ok, true);
  assert.equal(decTxnsBody.transactions.items[0].is_reversed, false);
  assert.equal(decTxnsBody.transactions.items[0].reversed_document_no, null);
  assert.equal(decTxnsBody.transactions.items[0].balance_after_minor, "3200000");

  // Overview shared advance matches BI shared_advance_closing_minor ("2500000")
  const ovRes = await handleGetPartnerFinanceOverview(getReq("/api/partner/finance"), "true", deps);
  assert.equal(ovRes.status, 200);
  const ovBody = await ovRes.json();
  assert.equal(ovBody.ok, true);
  assert.equal(ovBody.overview.summary.shared_advance_balance_minor, "2500000");
  assert.equal(ovBody.overview.summary.payable_minor, "5000000");
  assert.equal(ovBody.overview.summary.overdue_payable_minor, "4500000");

  // Monthly reports in Dec & Jan satisfy opening + obligations - paid - offset === closing
  for (const [periodId, expClosing, expOverdue] of [
    [DEC_PERIOD_ID, "3200000", "1200000"],
    [JAN_PERIOD_ID, "5000000", "4500000"],
  ]) {
    const repRes = await handleGetPartnerFinanceMonthlyReport(
      getReq(`/api/partner/finance/monthly?period_id=${periodId}`),
      "true",
      deps,
    );
    assert.equal(repRes.status, 200);
    const repBody = await repRes.json();
    assert.equal(repBody.ok, true);
    assert.equal(repBody.report.totals.closing_payable_minor, expClosing);
    assert.equal(repBody.report.totals.overdue_payable_minor, expOverdue);
    const row = repBody.report.rows[0];
    assert.equal(
      BigInt(row.opening_payable_minor) -
        BigInt(row.opening_advance_minor) +
        BigInt(row.obligations_in_month_minor) -
        BigInt(row.paid_and_advanced_in_month_minor) -
        BigInt(row.advance_offset_in_month_minor),
      BigInt(row.closing_balance_minor),
    );
  }
});

test("Partner overview UI filter, sort, Vietnamese search, and BigInt summary helpers", () => {
  const base = makeValidOverview().sub_ledgers[0];
  const books = [
    { ...base, book_key: "k_zero", project_id: "P_ZERO", project_display_name: "An Bình", project_active: true, current_balance_minor: "0", balance_direction: "BALANCED", payable_minor: "0", advance_minor: "0", overdue_payable_minor: "0", overdue_entry_count: 0, opening_balance_minor: "0", period_payable_minor: "0", period_paid_minor: "0" },
    { ...base, book_key: "k_pay_big", project_id: "P_PAY", project_display_name: "Điện tử Bắc Ninh", project_active: true, current_balance_minor: "9007199254741000", balance_direction: "PAYABLE", payable_minor: "9007199254741000", advance_minor: "0", overdue_payable_minor: "0", overdue_entry_count: 0, opening_balance_minor: "100", period_payable_minor: "9007199254741000", period_paid_minor: "100" },
    { ...base, book_key: "k_overdue", project_id: "P_OV", project_display_name: "Đông Á", project_active: false, current_balance_minor: "500000", balance_direction: "PAYABLE", payable_minor: "500000", advance_minor: "0", overdue_payable_minor: "500000", overdue_entry_count: 1, opening_balance_minor: "500000", period_payable_minor: "0", period_paid_minor: "0" },
    { ...base, book_key: "k_adv", project_id: "P_ADV", project_display_name: "Cơ khí Hà Nội", project_active: true, current_balance_minor: "-2000000", balance_direction: "ADVANCE", payable_minor: "0", advance_minor: "2000000", overdue_payable_minor: "0", overdue_entry_count: 0, opening_balance_minor: "-2000000", period_payable_minor: "0", period_paid_minor: "0" },
  ];

  // Default balance_desc: non-zero first, overdue prioritized over non-overdue, then abs desc, zero last
  assert.deepEqual(
    filterAndSortPartnerSubLedgers(books, { search: "", balanceFilter: "all", projectStatus: "all", sort: "balance_desc" }).map((b) => b.book_key),
    ["k_overdue", "k_pay_big", "k_adv", "k_zero"],
  );
  // Vietnamese diacritic-insensitive search
  assert.deepEqual(
    filterAndSortPartnerSubLedgers(books, { search: "dien tu bac", balanceFilter: "all", projectStatus: "all", sort: "balance_desc" }).map((b) => b.book_key),
    ["k_pay_big"],
  );
  // Balance & project status filters
  assert.equal(filterAndSortPartnerSubLedgers(books, { search: "", balanceFilter: "nonzero", projectStatus: "all", sort: "balance_desc" }).length, 3);
  assert.deepEqual(filterAndSortPartnerSubLedgers(books, { search: "", balanceFilter: "advance", projectStatus: "all", sort: "balance_desc" }).map((b) => b.book_key), ["k_adv"]);
  assert.deepEqual(filterAndSortPartnerSubLedgers(books, { search: "", balanceFilter: "balanced", projectStatus: "all", sort: "balance_desc" }).map((b) => b.book_key), ["k_zero"]);
  assert.deepEqual(filterAndSortPartnerSubLedgers(books, { search: "", balanceFilter: "all", projectStatus: "inactive", sort: "balance_desc" }).map((b) => b.book_key), ["k_overdue"]);
  assert.deepEqual(
    filterAndSortPartnerSubLedgers(books, { search: "", balanceFilter: "all", projectStatus: "all", sort: "name_asc" }).map((b) => b.book_key),
    ["k_zero", "k_adv", "k_pay_big", "k_overdue"],
  );
  // BigInt summary
  assert.deepEqual(summarizePartnerSubLedgers(books), {
    payable_minor: "9007199255241000",
    sub_ledger_advance_minor: "2000000",
    overdue_payable_minor: "500000",
    overdue_entry_count: 1,
    total_opening_balance_minor: "-1499900",
    total_period_payable_minor: "9007199254741000",
    total_period_paid_minor: "100",
    sub_ledger_count: 4,
  });
});
